import { createHash } from "node:crypto";
import { lockRoomCreation, roomLimitInTransaction } from "./billing-guard.mjs";
import { CommandError } from "./command-error.mjs";
import { boardIdFor } from "./iam-http.mjs";
import { orgCapabilitiesFor } from "./iam.mjs";
import { insertCurrentAddress } from "./pg/room-addresses.mjs";
import { projectBoard } from "./project.mjs";
import { currentTenant } from "./tenant.mjs";
import { reviewTour } from "./tour-review.mjs";
import { buildTourSnapshot } from "./tour-snapshot.mjs";
import { Y } from "./y.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const unavailable = () => new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);

// Reapply the projection to the frozen fronts alone. This remaps every identity
// (including pointers) and keeps future viewer-only fields out of live documents.
function materialize(snapshot) {
  const frozen = new Y.Doc();
  const doc = new Y.Doc();
  try {
    for (const item of snapshot.widgets) frozen.getMap("widgets").set(item.id, item);
    const { widgets, tour } = buildTourSnapshot(frozen, snapshot.tour, { includeFrameContents: true });
    doc.getMap("meta").set("title", tour.title);
    for (const item of widgets) {
      doc.getMap("widgets").set(item.id, item);
      doc.getMap("texts").set(item.id, new Y.Text(item.title ?? item.content ?? ""));
    }
    const basis = tour.schema === 2 ? reviewTour(doc, tour).basis : {};
    return { tour, basis, state: Buffer.from(Y.encodeStateAsUpdate(doc)), rows: projectBoard(doc).widgets };
  } finally {
    frozen.destroy();
    doc.destroy();
  }
}

async function destination(sql, orgId, userId) {
  const {
    rows: [membership],
  } = await sql.query(
    `select m.state, m.relation, o.read_only_at from org_memberships m join orgs o on o.id=m.org_id
      where m.org_id=$1 and m.user_id=$2 and o.suspended_at is null for share of o,m`,
    [orgId, userId],
  );
  if (membership?.state !== "active") throw unavailable();
  if (membership.read_only_at || !orgCapabilitiesFor(membership).includes("board.create")) {
    throw new CommandError("BOARD_CREATE_FORBIDDEN", "board creation is not allowed", 403);
  }
  await lockRoomCreation(sql, orgId);
}

async function createCopy(store, input, snapshot, index) {
  const { orgId, userId, requestId, sessionId, publication } = input;
  const sql = store.pool;
  await destination(sql, orgId, userId);
  const key = [orgId, userId, requestId];
  const hash = createHash("sha256")
    .update(JSON.stringify([publication.publication_id, index]))
    .digest("hex");
  const {
    rows: [prior],
  } = await sql.query(
    `select r.payload_hash, r.board_id, r.tour_id, r.step_id, a.slug
       from tour_copy_receipts r
       left join boards b on b.id=r.board_id and b.org_id=r.org_id and b.owner_id=r.actor_id and b.archived_at is null
       left join board_addresses a on a.board_id=b.id and a.retired_at is null
      where r.org_id=$1 and r.actor_id=$2 and r.request_id=$3`,
    key,
  );
  if (prior) {
    if (prior.payload_hash !== hash)
      throw new CommandError("IDEMPOTENCY_CONFLICT", "request id already used", 409);
    if (!prior.slug) throw unavailable();
    return { boardId: prior.board_id, slug: prior.slug, tourId: prior.tour_id, stepId: prior.step_id };
  }

  const problem = await roomLimitInTransaction(store, orgId);
  if (problem)
    throw Object.assign(new CommandError("PLAN_LIMIT", "active room limit reached", 402), { problem });
  const {
    rows: [team],
  } = await sql.query("select id from teams where org_id=$1 order by name, id limit 1 for share", [orgId]);
  if (!team) throw new CommandError("TEAM_REQUIRED", "create a team first");
  const { tour, basis, state, rows } = materialize(snapshot);
  const { revision, ...body } = tour;
  const { title, tourId } = tour;
  const stepId = tour.order[index];
  const boardId = boardIdFor(title);
  await sql.query(
    `insert into boards (id,title,org_id,team_id,owner_id,created_by,visibility,snapshot,snapshot_through,versions_enabled)
     values ($1,$2,$3,$4,$5,$5,'private',$6,0,false)`,
    [boardId, title, orgId, team.id, userId, state],
  );
  const slug = await insertCurrentAddress(sql, { boardId, title });
  await store.upsertWidgets(sql, boardId, rows);
  await sql.query("insert into board_tours (org_id,board_id,tour_id,revision,body,review_basis) values ($1,$2,$3,$4,$5,$6)", [
    orgId,
    boardId,
    tourId,
    revision,
    body,
    basis,
  ]);
  await sql.query(
    `insert into tour_copy_receipts (org_id,actor_id,request_id,payload_hash,board_id,tour_id,step_id)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [...key, hash, boardId, tourId, stepId],
  );
  await store.recordAudit({
    orgId,
    boardId,
    actorId: userId,
    sessionId,
    requestId,
    action: "board.tour.copy",
    subject: tourId,
  });
  return { boardId, slug, tourId, stepId };
}

// The caller owns the transaction and has locked and authorized the release.
// The local GUC changes only on this connection and resets on rollback or commit.
export async function copyPublication(input) {
  const { store, publication, orgId, userId, requestId, stepId } = input;
  if (!userId || currentTenant()?.orgId !== publication.org_id) throw unavailable();
  if (publication.allow_copy !== true) throw new CommandError("COPY_FORBIDDEN", "copy disabled", 403);
  if (![orgId, requestId].every((id) => typeof id === "string" && UUID.test(id))) {
    throw new CommandError("BAD_INPUT", "expected organization and request ids");
  }
  const { snapshot } = publication;
  const simple = snapshot?.tour?.schema === 1 && [1, 2].includes(snapshot.schema);
  const timed = snapshot?.schema === 2 && snapshot.tour?.schema === 2 && process.env.REMO_TOUR_TIMING === "1";
  if (!simple && !timed) throw unavailable();
  const index = stepId == null ? 0 : snapshot.tour.order.indexOf(stepId);
  if (!snapshot.tour.order[index]) throw new CommandError("BAD_INPUT", "unknown public step");
  const sql = store.pool;
  await sql.query("select set_config('app.org_id', $1, true)", [orgId]);
  const result = await createCopy(store, input, snapshot, index);
  await sql.query("select set_config('app.org_id', $1, true)", [publication.org_id]);
  if (
    publication.expires_at &&
    !(await sql.query("select 1 where clock_timestamp() < $1::timestamptz", [publication.expires_at]))
      .rowCount
  )
    throw unavailable();
  return result;
}
