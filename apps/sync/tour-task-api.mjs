import { featureLimit } from "./billing-guard.mjs";
import { CommandError } from "./command-error.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { accessForBoard, json } from "./iam-http.mjs";
import { startTask, taskCommand } from "./pg/tour-tasks.mjs";

const uuid = (id) => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
const text = (value, n) => typeof value === "string" && value.length <= n && value.trim() &&
  !value.includes("\0") && value.isWellFormed();

function valid(input, boardId) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const only = (...keys) => Object.keys(input).every((key) => key === "action" || keys.includes(key));
  if (input.action === "options") return only();
  if (input.action === "start") {
    const { sourceIds, seconds } = input;
    return only("baseTourId", "baseRevision", "audience", "goal", "seconds", "sourceIds") &&
      uuid(input.baseTourId) && uuid(input.baseRevision) && text(input.audience, 180) && text(input.goal, 180) &&
      Number.isInteger(seconds) && seconds >= 1 && seconds <= 12000 &&
      Array.isArray(sourceIds) && sourceIds.length <= 5 && new Set(sourceIds).size === sourceIds.length &&
      sourceIds.every((id) => text(id, 256) && id !== boardId);
  }
  if (!uuid(input.taskId)) return false;
  switch (input.action) {
    case "review":
    case "cancel":
      return only("taskId");
    case "accept":
      return only("taskId", "digest", "requestId") && uuid(input.requestId) && text(input.digest, 128);
    case "import":
      return only("taskId", "draft", "requestId") && uuid(input.requestId) && Boolean(input.draft);
    default:
      return false;
  }
}

async function managerOrg(store, boardId, userId) {
  const room = await accessForBoard({ store, boardId, userId });
  const access = room?.access;
  return access?.allowed && !room.unclaimed && access.sources.some((source) => source !== "link") &&
    access.capabilities.includes("board.manage") && access.capabilities.includes("board.edit")
    ? room.facts.board.orgId : null;
}

async function options(store, { orgId, boardId, actorId }) {
  if (await featureLimit(store, orgId, "integrations")) {
    throw new CommandError("PLAN_FEATURE", "integrations unavailable", 402);
  }
  const sources = [];
  // The home list alone does not imply authority to grant a third party access.
  for (const { id, title } of await store.listBoardsForOrg(orgId, actorId)) {
    if (id !== boardId && await managerOrg(store, id, actorId) === orgId) {
      sources.push({ boardId: id, title });
    }
  }
  return { sources };
}

export async function handleTourTaskRoutes({ method, parts, store, request, response, requireUser, session }) {
  if (parts.length !== 3 || parts[0] !== "boards" || !parts[1] || parts[2] !== "tour-tasks") return false;
  response.setHeader("Cache-Control", "no-store");
  const user = requireUser();
  if (!user) return true;
  const boardId = parts[1];
  try {
    if (method !== "POST") throw new CommandError("METHOD_NOT_ALLOWED", "use POST", 405);
    const body = await readJsonBodyResult(request, 256 * 1024);
    if (!body.ok || !valid(body.value, boardId)) {
      throw new CommandError("BAD_INPUT", "invalid task request", body.error === "TOO_LARGE" ? 413 : 422);
    }
    const input = body.value;
    // Cancellation remains available to the issuer after a downgrade. The
    // command checks the task owner and board, even if manager rights changed.
    const orgId = input.action === "cancel" ? await store.boardOrg(boardId) : await managerOrg(store, boardId, user.id);
    if (!orgId) throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
    const context = { orgId, boardId, actorId: user.id, sessionId: session.sessionId };
    const result = input.action === "options" ? await options(store, context)
      : input.action === "start" ? await startTask(store, { ...input, ...context })
      : await taskCommand(store, { ...context, input });
    json(response, 200, result);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    json(response, error.status, { error: error.code, stepId: error.stepId });
  }
  return true;
}
