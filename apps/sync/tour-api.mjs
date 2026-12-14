import { withBoardLock } from "./commands-api.mjs";
import { CommandError } from "./command-error.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { accessForBoard, json } from "./iam-http.mjs";
import { readTeamTours, runTourCommand } from "./pg/tours.mjs";
import { validateTourCommand } from "./tour-validation.mjs";

async function requireRoom(store, boardId, userId, edit) {
  const resolved = await accessForBoard({ store, boardId, userId });
  const access = resolved?.access;
  if (!access?.allowed || resolved.unclaimed || !resolved.facts.board.orgId ||
      !access.capabilities.includes("board.read") || !access.sources.some((source) => source !== "link")) {
    throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
  }
  if (edit && !access.capabilities.includes("board.edit")) {
    throw new CommandError("FORBIDDEN", "editing requires room edit rights", 403);
  }
  return resolved.facts.board.orgId;
}

export async function handleTourRoutes({ method, parts, store, request, response, requireUser, session }) {
  if (parts.length !== 3 || parts[0] !== "boards" || !parts[1] || parts[2] !== "tours") return false;
  if (method !== "GET" && method !== "POST") return false;
  const user = requireUser();
  if (!user) return true;
  response.setHeader("Cache-Control", "no-store");
  const boardId = parts[1];
  const authorize = () => requireRoom(store, boardId, user.id, method === "POST");
  try {
    const orgId = await authorize();
    const supportsTiming = request.headers?.["x-remo-tour-schema"] === "2";
    if (method === "GET") {
      json(response, 200, await readTeamTours(store, orgId, boardId, supportsTiming));
      return true;
    }
    const body = await readJsonBodyResult(request, 256 * 1024);
    if (!body.ok) throw new CommandError(body.error, "invalid tour request", body.error === "TOO_LARGE" ? 413 : 422);
    validateTourCommand(body.value);
    const result = await withBoardLock(boardId, () => runTourCommand({
      store, orgId, boardId, actorId: user.id, sessionId: session.sessionId, input: body.value, authorize, supportsTiming,
    }));
    json(response, 200, result);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    json(response, error.status, { error: error.code, message: error.message, stepId: error.stepId, cueId: error.cueId ?? error.accentId });
  }
  return true;
}
