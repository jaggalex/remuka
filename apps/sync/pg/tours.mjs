import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../ai-log.mjs";
import { CommandError } from "../command-error.mjs";
import { checkTourTargets } from "../tour-validation.mjs";
import { reviewDependencies, reviewTour } from "../tour-review.mjs";
import { insertCommandRun } from "./commands.mjs";

async function loadRows(store, orgId, boardId) {
  const { rows } = await store.pool.query(
    `select body, revision, review_basis from board_tours
      where org_id=$1 and board_id=$2 and body is not null order by created_at, tour_id`,
    [orgId, boardId],
  );
  return rows;
}

function route({ body, revision }) {
  return { ...body, revision };
}

export async function listTours(store, orgId, boardId) {
  return (await loadRows(store, orgId, boardId)).map(route);
}

function upgradeRequired() {
  return new CommandError("TOUR_UPGRADE_REQUIRED", "update client to use timed tours", 409);
}

export function publicTimingEnabled() {
  return process.env.REMO_TOUR_TIMING === "1" && process.env.REMO_TOUR_PUBLIC_TIMING === "1";
}

export async function readTeamTours(store, orgId, boardId, supportsTiming) {
  const rows = await loadRows(store, orgId, boardId);
  const tours = rows.map(route);
  const timed = rows.filter(row => row.body.schema === 2);
  if (!supportsTiming) {
    if (timed.length) throw upgradeRequired();
    return { tours };
  }
  const reviews = {};
  if (timed.length) {
    const doc = await store.roomDocument(boardId);
    // Share hashes, the cell index and the region scan budget across this read.
    const deps = reviewDependencies(doc);
    for (const { body, review_basis } of timed) {
      reviews[body.tourId] = reviewTour(doc, body, review_basis, [], deps).issues;
    }
  }
  return { tours, reviews, publicTimingEnabled: publicTimingEnabled(), timingEnabled: process.env.REMO_TOUR_TIMING === "1" };
}

function requestConflict() {
  return new CommandError("IDEMPOTENCY_CONFLICT", "request id already used", 409);
}

function resultFor(input, revision) {
  return input.action === "delete" ? { ok: true } : { tour: { ...input.tour, revision } };
}

async function writeTour(sql, { orgId, boardId, input, doc, revision, supportsTiming }) {
  const { tourId, revision: base } = input.tour ?? input;
  const ids = [orgId, boardId, tourId];
  const { rows: [previous] } = await sql.query(
    "select body, revision, retired_steps, review_basis from board_tours where org_id=$1 and board_id=$2 and tour_id=$3", ids,
  );
  if (previous ? !previous.body || previous.revision !== base : base !== null) {
    throw new CommandError("TOUR_CONFLICT", "tour changed, reload before editing", 409);
  }
  if (previous?.body.schema === 2 && (!supportsTiming || input.tour?.schema === 1)) throw upgradeRequired();
  if (input.action === "delete") {
    await sql.query(
      `update board_tours set body=null, retired_steps='{}', review_basis='{}', revision=$4
        where org_id=$1 and board_id=$2 and tour_id=$3`,
      [...ids, revision],
    );
    return;
  }
  const { revision: _base, ...body } = input.tour;
  if (!previous) {
    const { rows: [count] } = await sql.query(
      "select count(*)::int as total from board_tours where org_id=$1 and board_id=$2 and body is not null",
      [orgId, boardId],
    );
    if (count.total >= 20) throw new CommandError("TOUR_LIMIT", "too many tours");
  }
  const retired = new Set(previous?.retired_steps);
  const previousAnchors = new Map();
  if (previous?.body.schema === 2) {
    for (const step of Object.values(previous.body.byId)) {
      for (const cue of step.accents) previousAnchors.set(cue.id, cue.anchor);
    }
  }
  for (const id of body.order) {
    const oldTarget = previous?.body.byId[id]?.target;
    if (oldTarget && canonicalJson(oldTarget) !== canonicalJson(body.byId[id].target)) {
      throw new CommandError("TOUR_STEP_REPLACED", "a new target needs a new step id");
    }
    for (const cue of body.byId[id].accents ?? []) {
      const before = previousAnchors.get(cue.id);
      if (before && cue.anchor && canonicalJson(before) !== canonicalJson(cue.anchor)) {
        throw Object.assign(new CommandError("TOUR_ACCENT_REPLACED", "a new anchor needs a new accent id"),
          { stepId: id, cueId: cue.id });
      }
    }
    if (retired.has(id)) throw new CommandError("TOUR_STEP_RETIRED", "use a new step id");
  }
  for (const id of previous?.body.order ?? []) if (!body.byId[id]) retired.add(id);
  checkTourTargets(body, doc.getMap("widgets"));
  const basis = body.schema === 2 ? reviewTour(doc, body, previous?.review_basis, input.reviewed).basis : {};
  await sql.query(
    `insert into board_tours (org_id,board_id,tour_id,revision,body,retired_steps,review_basis)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (org_id,board_id,tour_id) do update set
       revision=excluded.revision, body=excluded.body, retired_steps=excluded.retired_steps,
       review_basis=excluded.review_basis`,
    [...ids, revision, body, [...retired], basis],
  );
}

// withTenant pins the connection used by permissions, command_runs and recordAudit.
// Lock even an empty room so concurrent creates cannot both claim its final slot.
export async function runTourCommand({ store, orgId, boardId, actorId, sessionId, input, authorize, supportsTiming }) {
  const doc = input.action === "save" ? await store.roomDocument(boardId) : null;
  const timed = input.tour?.schema === 2;
  const stale = () => new CommandError("TOUR_CONFLICT", "room changed, reload before review", 409);
  if (timed && !(await store.flushRoom(boardId))) throw stale();
  const execute = () => store.withTenant(orgId, async () => {
    const sql = store.pool;
    await sql.query("begin");
    try {
      const locked = await sql.query(
        "select room_revision from boards where org_id=$1 and id=$2 for update", [orgId, boardId],
      );
      if (!locked.rowCount || await authorize() !== orgId) {
        throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
      }
      const live = timed ? store.rooms.get(boardId) : null;
      if (timed && (live?.ydoc !== doc || live.revision !== BigInt(locked.rows[0].room_revision))) throw stale();
      const result = await applyTourCommand({ store, orgId, boardId, actorId, sessionId, input, doc, supportsTiming });
      // Yjs updates can still arrive while writing the journal and audit.
      if (timed && (live.pendingUpdates.length || live.logWriting || doc.isDestroyed)) throw stale();
      await sql.query("commit");
      return result;
    } catch (error) {
      await sql.query("rollback");
      throw error;
    }
  });
  return timed ? store.withRoomLock(boardId, execute) : execute();
}

// Both a manual save and a human acceptance run under the same board row
// lock. The caller owns the transaction so task revocation is atomic too.
export async function applyTourCommand({ store, orgId, boardId, actorId, sessionId, input, doc, acceptance, supportsTiming }) {
  if (input.tour?.schema === 2) {
    if (!supportsTiming || acceptance) throw upgradeRequired();
    if (process.env.REMO_TOUR_TIMING !== "1") throw new CommandError("TOUR_TIMING_DISABLED", "timing disabled", 403);
  }
  const sql = store.pool;
  const command = "board.tour." + input.action;
  const hash = createHash("sha256").update(canonicalJson(input)).digest("hex");
  const idempotencyKey = "tour:" + input.requestId;
  const prior = await store.findCommandRun(boardId, actorId, idempotencyKey);
  if (prior) {
    if (command !== prior.command || hash !== prior.result.hash ||
        canonicalJson(acceptance) !== canonicalJson(prior.result.acceptance)) throw requestConflict();
    return resultFor(input, prior.version);
  }
  const revision = randomUUID();
  await writeTour(sql, { orgId, boardId, input, doc, revision, supportsTiming });
  const rows = await insertCommandRun(sql, {
    boardId, actorId, command, idempotencyKey, result: { hash, acceptance }, version: revision,
  });
  if (!rows.length) throw requestConflict();
  await store.recordAudit({
    orgId, boardId, actorId, sessionId, requestId: input.requestId, action: command,
    subject: (input.tour ?? input).tourId, after: { revision },
  });
  return resultFor(input, revision);
}
