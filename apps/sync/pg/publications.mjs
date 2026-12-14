import { createHash, randomBytes, randomUUID } from "node:crypto";
import { canonicalJson } from "../ai-log.mjs";
import { CommandError } from "../command-error.mjs";
import { accessForBoard } from "../iam-http.mjs";
import { feedbackCommand } from "./tour-feedback.mjs";
import { copyPublication } from "../tour-copy.mjs";
import { publicTimingEnabled } from "./tours.mjs";
import { reviewTour } from "../tour-review.mjs";
import { buildTourSnapshot } from "../tour-snapshot.mjs";
import { Y } from "../y.mjs";
import { insertCommandRun } from "./commands.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const unavailable = () => new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
const stale = () => new CommandError("TOUR_CONFLICT", "prepare a fresh preview", 409);
const conflict = () => new CommandError("IDEMPOTENCY_CONFLICT", "request id already used", 409);
const forbidden = () => new CommandError("FORBIDDEN", "publication not allowed", 403);

async function transaction(store, orgId, run) {
  return store.withTenant(orgId, async () => {
    const sql = store.pool;
    await sql.query("begin");
    try {
      const result = await run(sql);
      await sql.query("commit");
      return result;
    } catch (error) {
      await sql.query("rollback");
      throw error;
    }
  });
}

function guestView(row) {
  return {
    publicationId: row.publication_id,
    expiresAt: row.expires_at.toISOString(),
    allowCopy: row.allow_copy,
    allowFeedback: row.allow_feedback,
    snapshot: row.snapshot,
  };
}

async function authorizedProjection({
  store,
  sql,
  orgId,
  publicationId,
  keyHash,
  fetchSnapshot,
  writing = false,
}) {
  // Do not fetch the document (or even the snapshot on a lease refresh).
  // Hold the release through copy so a committed revocation wins over later copies.
  const {
    rows: [publication],
  } = await sql.query(
    `select p.publication_id,p.org_id,p.board_id,p.tour_id,p.allow_copy,p.allow_feedback,p.expires_at
            ${!fetchSnapshot ? "" : ",p.snapshot"}
     from tour_publications p
     join org_policies f on f.org_id=p.org_id and f.can_share and f.tour_publications_enabled
     join orgs o on o.id=p.org_id and o.suspended_at is null and o.read_only_at is null
     join boards b on b.org_id=p.org_id and b.id=p.board_id
       and b.archived_at is null and b.frozen_at is null and b.owner_id is not null
     where p.org_id=$1 and p.publication_id=$2 and p.state='active'
       and p.key_hash=$3 and p.expires_at>clock_timestamp() for ${writing ? "update" : "share"} of p`,
    [orgId, publicationId, keyHash],
  );
  if (!publication) throw unavailable();
  const measures = await store.openOperatorActionsForBoard(publication.board_id, orgId);
  if (measures.some((m) => ["board_hide", "link_disable"].includes(m.kind))) throw unavailable();
  return publication;
}

export async function visitPublication({ store, publicationId, input, action, userId, sessionId }) {
  const keyHash = digest(input.key);
  const {
    rows: [{ org_id: orgId }],
  } = await store.pool.query("select remo_tour_publication_org($1,$2) as org_id", [publicationId, keyHash]);
  if (!orgId) throw unavailable();
  return transaction(store, orgId, async (sql) => {
    const read = (fetchSnapshot) =>
      authorizedProjection({
        store,
        sql,
        orgId,
        publicationId,
        keyHash,
        fetchSnapshot,
      });
    const publication = await read(action !== "check");
    if (action === "check") return { active: true };
    if (action === "open") return guestView(publication);
    if (!publication.allow_copy) throw new CommandError("COPY_FORBIDDEN", "copy not allowed", 403);
    const copied = await copyPublication({
      store,
      publication,
      userId,
      sessionId,
      orgId: input.orgId,
      requestId: input.requestId,
      stepId: input.stepId,
    });
    // Materialization can wait on quota or the destination tenant. Check
    // suspension, archive, operator measures and expiry again before commit.
    await read(false);
    return copied;
  });
}

async function authority({ store, boardId, actorId, input }, publishing) {
  const resolved = await accessForBoard({ store, boardId, userId: actorId });
  const access = resolved?.access;
  if (
    !access?.allowed ||
    resolved.unclaimed ||
    !resolved.facts.board.orgId ||
    !access.sources.some((source) => source !== "link")
  )
    throw unavailable();
  // Billing freezes prevent new conversation, but the original manager
  // can still find a question, inspect its context and remove private data.
  const cleanupOnly =
    access.canRevokeTourPublications &&
    (!input || ["revoke", "list", "frame", "delete", "purge"].includes(input.action));
  if (
    (!access.capabilities.includes("board.manage") && !cleanupOnly) ||
    (publishing && !access.capabilities.includes("board.export"))
  )
    throw forbidden();
  return resolved.facts;
}

async function policy(sql, facts, actorId, lock = "") {
  const {
    rows: [row],
  } = await sql.query(
    `select f.can_share,f.tour_publications_enabled, o.name, o.created_by
       from orgs o join org_policies f on f.org_id=o.id
       where o.id=$1 and o.suspended_at is null ${lock}`,
    [facts.board.orgId],
  );
  if (!row) throw unavailable();
  const writable = !facts.board.orgReadOnlyAt && !facts.board.frozenAt;
  return {
    orgName: row.name,
    canSetPolicy:
      writable &&
      row.created_by === actorId &&
      facts.viewer?.org?.state === "active" &&
      !!facts.viewer.isOrgAdmin,
    enabled: row.tour_publications_enabled,
    canShare: writable && row.can_share && !facts.operator?.linkDisabled && !facts.operator?.boardHidden,
  };
}

export async function listPublications(params) {
  const facts = await authority(params, false);
  const { store, boardId, actorId } = params;
  const settings = await policy(store.pool, facts, actorId);
  const { rows } = await store.pool.query(
    `select publication_id as "publicationId", tour_id as "tourId", allow_copy as "allowCopy",allow_feedback as "allowFeedback",
            snapshot->'tour'->>'title' as title,expires_at as "expiresAt"
       from tour_publications where org_id=$1 and board_id=$2 and state='active' and expires_at>now()`,
    [facts.board.orgId, boardId],
  );
  return { ...settings, publications: rows };
}

async function changePolicy(sql, orgId, enabled) {
  await sql.query("update org_policies set tour_publications_enabled=$2 where org_id=$1", [orgId, enabled]);
  return { enabled };
}

function requireReader(schema, supportsTiming) {
  if (schema === 2 && !supportsTiming)
    throw new CommandError("TOUR_UPGRADE_REQUIRED", "update client to review timed tours", 409);
}

function checkPublication(doc, row, supportsTiming) {
  requireReader(row.body.schema, supportsTiming);
  if (row.body.schema !== 2) return;
  if (!publicTimingEnabled()) throw new CommandError("TOUR_TIMING_DISABLED", "timed publishing disabled", 403);
  const issue = reviewTour(doc, row.body, row.review_basis).issues[0];
  if (issue) throw Object.assign(new CommandError("TOUR_REVIEW_REQUIRED", "review the step", 409), { stepId: issue.stepId });
}

async function prepare(sql, { orgId, boardId, actorId, doc, input, supportsTiming }) {
  const {
    rows: [row],
  } = await sql.query(
    "select body, review_basis from board_tours where org_id=$1 and board_id=$2 and tour_id=$3 and revision=$4",
    [orgId, boardId, input.tourId, input.revision],
  );
  if (!row?.body) throw stale();
  checkPublication(doc, row, supportsTiming);
  const review = { omitted: 0 };
  const snapshot = buildTourSnapshot(doc, { ...row.body, revision: input.revision }, {
    includeFrameContents: input.includeFrameContents === true, review,
  });
  requireReader(snapshot.schema, supportsTiming);
  const source = digest(Y.encodeStateAsUpdate(doc));
  const publicationId = randomUUID();
  const expiresAt = new Date(Date.now() + input.days * 86400000).toISOString();
  const view = {
    publicationId,
    snapshot,
    expiresAt,
    allowCopy: input.allowCopy,
    allowFeedback: input.allowFeedback === true,
  };
  const hash = digest(canonicalJson(view));
  // An author only needs one pending approval for a given tour.
  await sql.query(
    `delete from tour_publications where org_id=$1 and board_id=$2 and state='ready'
      and ((actor_id=$3 and tour_id=$4) or prepared_until<=now())`,
    [orgId, boardId, actorId, input.tourId],
  );
  await sql.query(
    `insert into tour_publications
       (org_id,board_id,actor_id,tour_id,revision,publication_id,snapshot,snapshot_hash,source_hash,expires_at,allow_copy,allow_feedback)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      orgId,
      boardId,
      actorId,
      input.tourId,
      input.revision,
      publicationId,
      snapshot,
      hash,
      source,
      expiresAt,
      input.allowCopy,
      view.allowFeedback,
    ],
  );
  return { ...view, hash, ...(review.omitted ? { omitted: review.omitted } : {}) };
}

// Activation retries need the original client nonce AND a server-generated
// random seed. Never store the nonce in command_runs or audit_events.
function linkKey(seed, requestId) {
  return createHash("sha256").update(seed).update(requestId).digest("base64url");
}

async function activate(sql, { orgId, boardId, actorId, doc, input, supportsTiming }, seed) {
  const {
    rows: [row],
  } = await sql.query(
    `select p.*, t.body, t.review_basis from tour_publications p join board_tours t using(org_id,board_id,tour_id,revision)
      where p.org_id=$1 and p.board_id=$2 and p.actor_id=$3 and p.publication_id=$4
        and p.state='ready' and p.prepared_until>clock_timestamp() and t.body is not null for update of p`,
    [orgId, boardId, actorId, input.publicationId],
  );
  if (
    !row ||
    row.snapshot_hash !== input.hash ||
    digest(canonicalJson(guestView(row))) !== input.hash ||
    digest(Y.encodeStateAsUpdate(doc)) !== row.source_hash
  )
    throw stale();
  checkPublication(doc, row, supportsTiming);
  requireReader(row.snapshot.schema, supportsTiming);
  const key = linkKey(seed, input.requestId);
  await sql.query(
    `select remo_close_release(publication_id) from tour_publications
      where org_id=$1 and board_id=$2 and tour_id=$3 and state='active'`,
    [orgId, boardId, row.tour_id],
  );
  await sql.query("update tour_publications set state='active',key_hash=$2 where publication_id=$1", [
    input.publicationId,
    digest(key),
  ]);
  return { publicationId: input.publicationId, key };
}

async function replay(sql, { orgId, boardId, actorId, input, supportsTiming }, result) {
  if (input.action === "policy") return { enabled: input.enabled };
  if (input.action === "revoke") return { ok: true };
  const {
    rows: [row],
  } = await sql.query(
    `select * from tour_publications where org_id=$1 and board_id=$2 and actor_id=$3 and publication_id=$4
      and expires_at>now() and (state='active' or (state='ready' and prepared_until>now()))`,
    [orgId, boardId, actorId, result.publicationId],
  );
  if (!row) throw stale();
  requireReader(row.snapshot.schema, supportsTiming);
  if (input.action === "prepare") return { ...guestView(row), hash: row.snapshot_hash, ...(result.omitted ? { omitted: result.omitted } : {}) };
  const key = linkKey(result.seed, input.requestId);
  if (digest(key) !== row.key_hash) throw stale();
  return { publicationId: row.publication_id, key };
}

async function execute(sql, params, seed) {
  const { orgId, boardId, input } = params;
  if (input.action === "policy") return changePolicy(sql, orgId, input.enabled);
  if (input.action === "prepare") return prepare(sql, params);
  if (input.action === "activate") return activate(sql, params, seed);
  const result = await sql.query(
    `select remo_close_release(publication_id) from tour_publications
      where org_id=$1 and board_id=$2 and publication_id=$3 and state='active'`,
    [orgId, boardId, input.publicationId],
  );
  if (!result.rowCount) throw unavailable();
  return { ok: true };
}

export async function runPublicationCommand(params) {
  const { store, boardId, actorId, sessionId, input } = params;
  const publishing = ["prepare", "activate"].includes(input.action);
  const {
    board: { orgId },
  } = await authority(params, publishing);
  const doc = publishing ? await store.roomDocument(boardId) : null;
  if (publishing && !(await store.flushRoom(boardId))) throw stale();
  const command = "board.publication." + input.action;
  const hash = digest(canonicalJson(input));
  const idempotencyKey = "publication:" + digest(input.requestId);
  const context = { ...params, orgId, doc };
  const issue = () =>
    transaction(store, orgId, async (sql) => {
      const {
        rows: [room],
      } = await sql.query("select room_revision from boards where org_id=$1 and id=$2 for update", [
        orgId,
        boardId,
      ]);
      if (!room) throw unavailable();
      const facts = await authority(params, publishing);
      const settings = await policy(
        sql,
        facts,
        actorId,
        input.action === "policy" ? "for update of f for share of o" : "for share of f,o",
      );
      if (input.action === "policy" && !settings.canSetPolicy) throw forbidden();
      if ((publishing && !settings.enabled) || ((publishing || input.enabled) && !settings.canShare)) {
        throw new CommandError("PUBLICATION_DISABLED", "public tours disabled", 403);
      }
      const prior = await store.findCommandRun(boardId, actorId, idempotencyKey);
      if (prior) {
        if (command !== prior.command || hash !== prior.result.hash) throw conflict();
        return replay(sql, context, prior.result);
      }
      const live = store.rooms.get(boardId);
      if (publishing && (live?.ydoc !== doc || BigInt(room.room_revision) !== live.revision)) throw stale();
      const seed = input.action === "activate" ? randomBytes(32).toString("hex") : undefined;
      const response = await execute(sql, context, seed);
      const publicationId = response.publicationId ?? input.publicationId;
      const rows = await insertCommandRun(sql, {
        boardId,
        actorId,
        command,
        idempotencyKey,
        result: { hash, publicationId, seed, omitted: response.omitted },
        version: randomUUID(),
      });
      if (!rows.length) throw conflict();
      await store.recordAudit({
        orgId,
        boardId,
        actorId,
        sessionId,
        requestId: seed ? null : input.requestId,
        action: command,
        subject: publicationId ?? orgId,
        after: {
          enabled: input.enabled,
          allowCopy: response.allowCopy,
          allowFeedback: response.allowFeedback,
        },
      });
      // Socket writes can reach the Y.Doc during asynchronous DB work even
      // though teardown and replacement wait on the room lock.
      if (publishing && (live.pendingUpdates.length || live.logWriting || doc.isDestroyed)) throw stale();
      return response;
    });
  return publishing ? store.withRoomLock(boardId, issue) : issue();
}

// ADR-347. A browser principal may only ask about an active release. Managers
// enter through the non-link room permission even to inspect a closed release.
export async function runFeedback(params) {
  const { store, input, publicationId, guestHash, boardId, actorId } = params;
  if (publicationId) {
    if (boardId || actorId || !/^[a-f0-9]{64}$/.test(guestHash)) throw unavailable();
    const keyHash = digest(input.key);
    const {
      rows: [{ org_id: orgId }],
    } = await store.pool.query("select remo_tour_publication_org($1,$2) as org_id", [publicationId, keyHash]);
    if (!orgId) throw unavailable();
    return transaction(store, orgId, async (sql) => {
      const read = (fetchSnapshot, writing = false) =>
        authorizedProjection({ store, sql, orgId, publicationId, keyHash, fetchSnapshot, writing });
      const publication = await read(input.action === "ask", input.action !== "list");
      if (!publication.allow_feedback) throw unavailable();
      const result = await feedbackCommand({
        ...params,
        sql,
        orgId,
        boardId: publication.board_id,
        publication,
      });
      await read(false);
      return result;
    });
  }
  if (guestHash || !actorId || !boardId) throw unavailable();
  const facts = await authority(params, false);
  const orgId = facts.board.orgId;
  return transaction(store, orgId, async (sql) => {
    if (input.action !== "list" && input.action !== "frame") {
      await sql.query("select id from boards where org_id=$1 and id=$2 for share", [orgId, boardId]);
    }
    const current = await authority(params, false);
    if (current.board.orgId !== orgId) throw unavailable();
    const settings = await policy(sql, current, actorId);
    const canReply = settings.enabled && settings.canShare;
    const result = await feedbackCommand({ ...params, sql, orgId, canReply });
    if (input.action === "reply") {
      const latest = await authority(params, false);
      const status = await policy(sql, latest, actorId);
      if (!status.enabled || !status.canShare) throw unavailable();
    }
    return result;
  });
}
