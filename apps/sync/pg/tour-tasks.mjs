// ADR-348. The only write an agent can make is an unshared proposal.
// All principals are checked against the whole assignment on every operation.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { canonicalJson } from "../ai-log.mjs";
import { featureLimit } from "../billing-guard.mjs";
import { CommandError } from "../command-error.mjs";
import { withBoardLock } from "../commands-api.mjs";
import { hashToken } from "../iam.mjs";
import { accessForBoard } from "../iam-http.mjs";
import { checkTourTargets, validateTourCommand } from "../tour-validation.mjs";
import { Y } from "../y.mjs";
import { applyTourCommand } from "./tours.mjs";

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const label = (value, max = 180) => typeof value === "string" && value.length <= max && value.trim() &&
  value.isWellFormed() && !value.includes("\0");
const hash = data => createHash("sha256").update(data).digest("hex");
const unavailable = () => new CommandError("RESOURCE_NOT_AVAILABLE", "task unavailable", 404);
const conflict = () => new CommandError("TOUR_CONFLICT", "context changed, start a new task", 409);
const invalid = () => new CommandError("BAD_INPUT", "invalid task input");

async function transaction(store, operation) {
  await store.pool.query("begin");
  try {
    const result = await operation();
    await store.pool.query("commit");
    return result;
  } catch (error) {
    await store.pool.query("rollback");
    throw error;
  }
}

// Lock rooms in a stable order even when two authors pick each other's rooms.
// Never load a document before checking both tenant and non-link rights.
async function rooms(store, orgId, actorId, ids) {
  const { rows } = await store.pool.query(
    `select id, room_revision from boards where id=any($1::text[]) and org_id=$2
     order by id for update`, [ids, orgId],
  );
  if (rows.length !== ids.length) throw unavailable();
  for (const boardId of ids) {
    const room = await accessForBoard({ store, boardId, userId: actorId });
    const access = room?.access;
    if (!access?.allowed || room.unclaimed || room.facts.board.orgId !== orgId ||
        !access.capabilities.includes("board.manage") || !access.capabilities.includes("board.edit") ||
        !access.sources.some(source => source !== "link")) throw unavailable();
  }
  const problem = await featureLimit(store, orgId, "integrations");
  if (problem) throw Object.assign(new CommandError("PLAN_FEATURE", "integrations required", 402), { problem });
  const docs = new Map();
  for (const { id, room_revision: revision } of rows) {
    docs.set(id, await store.roomDocument(id));
    // A stale room on another process cannot attest the latest revision.
    if (store.rooms.get(id)?.revision !== BigInt(revision)) throw conflict();
  }
  return docs;
}

const fingerprint = docs => hash(canonicalJson(
  [...docs].map(([id, doc]) => [id, hash(Y.encodeStateAsUpdate(doc))]),
));

async function baseTour(store, orgId, boardId, { baseTourId, baseRevision }) {
  const { rows: [row] } = await store.pool.query(
    `select body from board_tours where org_id=$1 and board_id=$2
     and tour_id=$3 and revision=$4 for share`, [orgId, boardId, baseTourId, baseRevision],
  );
  if (!row?.body || row.body.schema !== 1) throw conflict();
  return { ...row.body, revision: baseRevision };
}

export async function startTask(store, options) {
  const { orgId, actorId, sessionId, boardId, baseTourId, baseRevision, audience, goal, seconds, sourceIds = [] } = options;
  if (!uuid(baseTourId) || !uuid(baseRevision) || !label(audience) || !label(goal) ||
      !Number.isInteger(seconds) || seconds < 1 || seconds > 12000 ||
      !Array.isArray(sourceIds) || sourceIds.length > 5 || !sourceIds.every(id => label(id, 256)) ||
      new Set([boardId, ...sourceIds]).size !== sourceIds.length + 1) throw invalid();

  return store.withTenant(orgId, () => transaction(store, async () => {
    const docs = await rooms(store, orgId, actorId, [boardId, ...sourceIds]);
    await baseTour(store, orgId, boardId, options);
    const taskId = randomUUID();
    const tourId = randomUUID();
    async function issue(id, mode) {
      const token = "remo_room_" + randomBytes(32).toString("base64url");
      const grant = await store.createExternalAgentGrant({
        orgId, boardId: id, issuerId: actorId, hash: hashToken(token), mode, minutes: 60,
      });
      await store.recordAudit({
        actorId, sessionId, orgId, boardId: id, action: "external_agent.grant.created",
        subject: grant.id, after: { taskId, mode },
      });
      return { boardId: id, token, grantId: grant.id, expiresAt: grant.expires_at };
    }
    const target = await issue(boardId, "tour_draft");
    const sources = [];
    for (const id of sourceIds) sources.push(await issue(id, "tour_source"));
    const context = { tourId, baseTourId, baseRevision, audience, goal, seconds, sourceIds, fingerprint: fingerprint(docs) };
    await store.pool.query(
      `insert into tour_tasks(task_id,org_id,board_id,draft_grant,source_grants,context,expires_at)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [taskId, orgId, boardId, target.grantId, sources.map(s => s.grantId), context, target.expiresAt],
    );
    await store.recordAudit({ actorId, sessionId, orgId, boardId, action: "board.tour_task.start", subject: taskId });
    return { taskId, tourId, ...target, sources };
  }));
}

// Caller is tenant-scoped. Serialize edits to the private proposal, including
// a retry racing a newer proposal. Cancellation must work after access loss.
async function lookup(store, { grantId, taskId, actorId, orgId, boardId, allowMissing = false }) {
  if (grantId ? !uuid(grantId) : !uuid(taskId)) throw invalid();
  const { rows: [task] } = await store.pool.query(
    `select t.*, g.issuer_id from tour_tasks t join external_agent_grants g on g.id=t.draft_grant
     where ${grantId
       ? "(t.draft_grant=$1 or t.source_grants @> array[$1::uuid])"
       : "t.task_id=$1 and g.issuer_id=$2 and t.org_id=$3 and t.board_id=$4"}
     for update of t`,
    grantId ? [grantId] : [taskId, actorId, orgId, boardId],
  );
  if (!task && !allowMissing) throw unavailable();
  return task;
}

async function check(store, task) {
  const ids = [task.board_id, ...task.context.sourceIds];
  const grantIds = [task.draft_grant, ...task.source_grants];
  const docs = await rooms(store, task.org_id, task.issuer_id, ids);
  const { rows } = await store.pool.query(
    `select g.id, g.board_id, g.mode from external_agent_grants g join users u on u.id=g.issuer_id
     where g.id=any($1::uuid[]) and g.org_id=$2 and g.issuer_id=$3 and u.state='active'
       and g.revoked_at is null and least(g.expires_at,$4::timestamptz)>clock_timestamp()
     order by g.id for update of g`,
    [grantIds, task.org_id, task.issuer_id, task.expires_at],
  );
  if (!grantIds.every((id, i) => rows.some(g => g.id === id && g.board_id === ids[i] &&
      g.mode === (i === 0 ? "tour_draft" : "tour_source")))) throw unavailable();
  const base = await baseTour(store, task.org_id, task.board_id, task.context);
  if (fingerprint(docs) !== task.context.fingerprint) throw conflict();
  return { docs, base };
}

export async function assertTaskGrant(store, grantId) {
  await transaction(store, async () => check(store, await lookup(store, { grantId })));
}

function validateDraft(task, docs, draft, refs) {
  if (draft?.schema !== 1 || draft.tourId !== task.context.tourId || draft.revision !== null ||
      !Array.isArray(refs) || refs.length > 500) throw invalid();
  validateTourCommand({ action: "save", requestId: task.task_id, tour: draft });
  if (!draft.order.length || Buffer.byteLength(JSON.stringify(draft)) > 250 * 1024) throw invalid();
  checkTourTargets(draft, docs.get(task.board_id).getMap("widgets"));
  for (const ref of refs) {
    if (!ref || Object.keys(ref).some(k => !["stepId", "boardId", "widgetId"].includes(k)) ||
        !draft.order.includes(ref.stepId) || !docs.has(ref.boardId) ||
        !docs.get(ref.boardId).getMap("widgets").has(ref.widgetId)) {
      throw Object.assign(invalid(), { stepId: uuid(ref?.stepId) ? ref.stepId : undefined });
    }
  }
  const seconds = draft.order.reduce((n, id) => n + draft.byId[id].seconds, 0);
  const warnings = seconds > task.context.seconds ? ["DURATION_EXCEEDED"] : [];
  return { valid: true, seconds, warnings, sourceCount: refs.length };
}

async function saveProposal(store, task, draft, sourceRefs, imported, key) {
  if (typeof key !== "string" || !/^[!-~]{1,128}$/.test(key)) throw invalid();
  const keyHash = hash((imported ? "manual:" : "agent:") + key);
  const digest = hash(canonicalJson({ draft, sourceRefs, imported }));
  const prior = task.receipts.find(item => item.keyHash === keyHash);
  if (prior) {
    if (prior.digest !== digest) throw new CommandError("IDEMPOTENCY_CONFLICT", "key already used", 409);
    return prior.proposalId;
  }
  if (task.receipts.length >= 100) throw new CommandError("TASK_LIMIT", "start a new task", 429);
  const proposalId = randomUUID();
  const proposal = { draft, digest, proposalId, sourceRefs, imported };
  await store.pool.query(
    "update tour_tasks set proposal=$2, receipts=receipts || $3::jsonb where task_id=$1",
    [task.task_id, proposal, { keyHash, digest, proposalId }],
  );
  return proposalId;
}

export async function agentTask(store, grantId, tool, input) {
  return transaction(store, async () => {
    const task = await lookup(store, { grantId });
    if (task.draft_grant !== grantId || input?.taskId !== task.task_id ||
        input.tourId !== task.context.tourId) throw unavailable();
    const { docs, base } = await check(store, task);
    let result;
    if (tool === "read_tour") {
      const { tourId, baseRevision, audience, goal, seconds, sourceIds } = task.context;
      result = { taskId: task.task_id, tourId, baseRevision, audience, goal, seconds, sourceIds, base };
    } else if (tool === "validate_tour_draft" || tool === "save_tour_draft") {
      const { draft, baseRevision, sourceRefs = [], idempotencyKey } = input;
      if (baseRevision !== task.context.baseRevision) throw conflict();
      result = validateDraft(task, docs, draft, sourceRefs);
      if (tool === "save_tour_draft") {
        const proposalId = await saveProposal(store, task, draft, sourceRefs, false, idempotencyKey);
        const digest = hash(canonicalJson({ draft, sourceRefs, imported: false }));
        result = { proposalId, digest, status: "pending_review" };
      }
    } else throw invalid();
    await store.recordAudit({
      actorType: "external_agent", actorId: grantId, orgId: task.org_id, boardId: task.board_id,
      action: "external_agent.task." + tool, subject: task.task_id,
    });
    return result;
  });
}

async function finish(store, task, sessionId) {
  const { rows } = await store.pool.query(
    `update external_agent_grants set revoked_at=clock_timestamp()
     where org_id=$1 and id=any($2::uuid[]) and revoked_at is null returning board_id,id`,
    [task.org_id, [task.draft_grant, ...task.source_grants]],
  );
  for (const row of rows) {
    await store.recordAudit({
      orgId: task.org_id, boardId: row.board_id, actorId: task.issuer_id, sessionId,
      action: "external_agent.grant.revoked", subject: row.id, after: { taskId: task.task_id },
    });
  }
  await store.pool.query("delete from tour_tasks where task_id=$1", [task.task_id]);
}

// Accept is terminal and removes private context. Recover a lost HTTP reply
// from the saved route only if that exact version is still accessible. Never
// restore or replay an old draft, even if the route was subsequently deleted.
async function acceptedCopy(store, { orgId, boardId, actorId, input }) {
  const { taskId, requestId, digest } = input;
  if (!uuid(requestId)) throw invalid();
  await rooms(store, orgId, actorId, [boardId]);
  const prior = await store.findCommandRun(boardId, actorId, "tour:" + requestId);
  const receipt = prior?.result?.acceptance;
  if (!receipt || receipt.taskId !== taskId || receipt.orgId !== orgId || prior.command !== "board.tour.save") {
    throw unavailable();
  }
  if (receipt.digest !== digest) throw conflict();
  const tour = await baseTour(store, orgId, boardId, { baseTourId: receipt.tourId, baseRevision: prior.version });
  return { proposal: null, tour };
}

export function taskCommand(store, { orgId, boardId, actorId, sessionId, input }) {
  const { action, taskId, requestId } = input;
  return store.withTenant(orgId, () => withBoardLock(boardId, () => transaction(store, async () => {
    const task = await lookup(store, { taskId, actorId, orgId, boardId, allowMissing: action === "accept" });
    if (!task) return acceptedCopy(store, { orgId, boardId, actorId, input });
    const audit = () => store.recordAudit({
      orgId, boardId, actorId, sessionId, action: "board.tour_task." + action, subject: taskId, requestId,
    });
    if (action === "cancel") {
      await finish(store, task, sessionId);
      await audit();
      return { proposal: null };
    }
    const { docs } = await check(store, task);
    if (action === "review") return { proposal: task.proposal };
    if (!uuid(requestId)) throw invalid();
    if (action === "import") {
      validateDraft(task, docs, input.draft, []);
      await saveProposal(store, task, input.draft, [], true, requestId);
      await audit();
      const { rows: [result] } = await store.pool.query("select proposal from tour_tasks where task_id=$1", [taskId]);
      return result;
    }
    if (action !== "accept") throw invalid();
    if (!task.proposal || input.digest !== task.proposal.digest) throw conflict();
    const { draft, sourceRefs } = task.proposal;
    validateDraft(task, docs, draft, sourceRefs);
    const { tour } = await applyTourCommand({
      store, orgId, actorId, sessionId, boardId, doc: docs.get(boardId),
      input: { action: "save", requestId, tour: draft },
      acceptance: { taskId, orgId, digest: input.digest, tourId: draft.tourId },
    });
    await finish(store, task, sessionId);
    await audit();
    return { proposal: null, tour };
  })));
}
