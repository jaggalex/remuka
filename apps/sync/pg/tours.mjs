import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../ai-log.mjs";
import { CommandError } from "../command-error.mjs";
import { checkTourTargets } from "../tour-validation.mjs";
import { insertCommandRun } from "./commands.mjs";

export async function listTours(store, orgId, boardId) {
  const { rows } = await store.pool.query(
    `select body, revision from board_tours
      where org_id=$1 and board_id=$2 and body is not null order by created_at, tour_id`,
    [orgId, boardId],
  );
  return rows.map(({ body, revision }) => ({ ...body, revision }));
}

function requestConflict() {
  return new CommandError("IDEMPOTENCY_CONFLICT", "request id already used", 409);
}

function resultFor(input, revision) {
  return input.action === "delete" ? { ok: true } : { tour: { ...input.tour, revision } };
}

async function writeTour(sql, { orgId, boardId, input, doc, revision }) {
  const { tourId, revision: base } = input.tour ?? input;
  const ids = [orgId, boardId, tourId];
  const { rows: [previous] } = await sql.query(
    "select body, revision, retired_steps from board_tours where org_id=$1 and board_id=$2 and tour_id=$3", ids,
  );
  if (previous ? !previous.body || previous.revision !== base : base !== null) {
    throw new CommandError("TOUR_CONFLICT", "tour changed, reload before editing", 409);
  }
  if (input.action === "delete") {
    await sql.query(
      `update board_tours set body=null, retired_steps='{}', revision=$4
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
  for (const id of body.order) {
    const oldTarget = previous?.body.byId[id]?.target;
    if (oldTarget && canonicalJson(oldTarget) !== canonicalJson(body.byId[id].target)) {
      throw new CommandError("TOUR_STEP_REPLACED", "a new target needs a new step id");
    }
    if (retired.has(id)) throw new CommandError("TOUR_STEP_RETIRED", "use a new step id");
  }
  for (const id of previous?.body.order ?? []) if (!body.byId[id]) retired.add(id);
  checkTourTargets(body, doc.getMap("widgets"));
  await sql.query(
    `insert into board_tours (org_id,board_id,tour_id,revision,body,retired_steps)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (org_id,board_id,tour_id) do update set
       revision=excluded.revision, body=excluded.body, retired_steps=excluded.retired_steps`,
    [...ids, revision, body, [...retired]],
  );
}

// withTenant pins the connection used by permissions, command_runs and recordAudit.
// Lock even an empty room so concurrent creates cannot both claim its final slot.
export async function runTourCommand({ store, orgId, boardId, actorId, sessionId, input, authorize }) {
  const doc = input.action === "save" ? await store.roomDocument(boardId) : null;
  return store.withTenant(orgId, async () => {
    const sql = store.pool;
    await sql.query("begin");
    try {
      const locked = await sql.query(
        "select id from boards where org_id=$1 and id=$2 for update", [orgId, boardId],
      );
      if (!locked.rowCount || await authorize() !== orgId) {
        throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
      }
      const result = await applyTourCommand({ store, orgId, boardId, actorId, sessionId, input, doc });
      await sql.query("commit");
      return result;
    } catch (error) {
      await sql.query("rollback");
      throw error;
    }
  });
}

// Both a manual save and a human acceptance run under the same board row
// lock. The caller owns the transaction so task revocation is atomic too.
export async function applyTourCommand({ store, orgId, boardId, actorId, sessionId, input, doc, acceptance }) {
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
  await writeTour(sql, { orgId, boardId, input, doc, revision });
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
