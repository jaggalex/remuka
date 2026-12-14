import { feedbackInput, guestCookie, guestIdentity } from "./feedback-input.mjs";
import { planLimitResponse } from "./billing-guard.mjs";
import { withBoardLock } from "./commands-api.mjs";
import { CommandError } from "./command-error.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { json } from "./iam-http.mjs";
import { feedbackContact, feedbackMailEnabled } from "./tour-contact.mjs";
import {
  runFeedback,
  listPublications,
  runPublicationCommand,
  visitPublication,
} from "./pg/publications.mjs";

const uuid = (s) => typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const fields = (body, allowed) => Object.keys(body).every((k) => allowed.includes(k));

function valid(input) {
  if (!uuid(input.requestId)) return false;
  const base = ["action", "requestId"];
  switch (input.action) {
    case "policy":
      return fields(input, [...base, "enabled"]) && typeof input.enabled === "boolean";
    case "prepare":
      return (
        fields(input, [...base, "tourId", "revision", "days", "allowCopy", "allowFeedback", "includeFrameContents"]) &&
        uuid(input.tourId) &&
        uuid(input.revision) &&
        [1, 7, 30].includes(input.days) &&
        typeof input.allowCopy === "boolean" &&
        (input.includeFrameContents === undefined || typeof input.includeFrameContents === "boolean") &&
        (input.allowFeedback === undefined || typeof input.allowFeedback === "boolean")
      );
    case "activate":
      return (
        fields(input, [...base, "publicationId", "hash"]) &&
        uuid(input.publicationId) &&
        typeof input.hash === "string" &&
        /^[0-9a-f]{64}$/.test(input.hash)
      );
    case "revoke":
      return fields(input, [...base, "publicationId"]) && uuid(input.publicationId);
    default:
      return false;
  }
}

async function read(request, limit = 4096) {
  const result = await readJsonBodyResult(request, limit);
  if (!result.ok) throw new CommandError(result.error, "bad body", result.error === "TOO_LARGE" ? 413 : 422);
  if (!result.value || typeof result.value !== "object" || Array.isArray(result.value)) {
    throw new CommandError("BAD_INPUT", "bad body");
  }
  return result.value;
}

export async function handlePublicationRoutes({
  method,
  parts,
  store,
  request,
  response,
  session,
  secure,
  mailConfig,
  requireUser,
}) {
  if (parts.length !== 3 || !parts[1]) return false;
  const [prefix, id, action] = parts;
  const feedback = action === "feedback" && method === "POST";
  const author =
    prefix === "boards" && (action === "publications" || feedback) && ["GET", "POST"].includes(method);
  const guest =
    prefix === "publications" &&
    (feedback || ["open", "check", "copies"].includes(action)) &&
    method === "POST";
  if (!author && !guest) return false;
  response.setHeader("Cache-Control", "no-store");
  const user = author || action === "copies" ? requireUser() : null;
  if (!user && (author || action === "copies")) return true;
  try {
    if (feedback) {
      if (guest && !uuid(id)) throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
      const identity = guest ? guestIdentity(request, id, session) : null;
      if (guest && !identity) throw new CommandError("FEEDBACK_SESSION", "reopen tour", 401);
      const input = feedbackInput(await read(request, 32 * 1024), guest);
      const result = await runFeedback({
        store,
        input,
        sessionId: session?.sessionId,
        ...(guest ? { publicationId: id, ...identity } : { boardId: id, actorId: user.id }),
        contact: (args) => feedbackContact({ ...args, mailConfig }),
      });
      if (result instanceof CommandError) throw result;
      if (input.action === "list")
        result.mailEnabled = guest && (await feedbackMailEnabled(store, mailConfig));
      json(response, input.action === "ask" ? 201 : 200, result);
    } else if (guest) {
      const input = await read(request);
      if (!uuid(id) || typeof input.key !== "string" || !/^[\w-]{43}$/.test(input.key)) {
        throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
      }
      if (!fields(input, action === "copies" ? ["key", "orgId", "requestId", "stepId"] : ["key"])) {
        throw new CommandError("BAD_INPUT", "unknown field");
      }
      const result = await visitPublication({
        store,
        publicationId: id,
        input,
        action,
        userId: user?.id,
        sessionId: session?.sessionId,
      });
      const cookie =
        action === "open" ? guestCookie(request, result, session, secure, Date.now(), response) : null;
      json(response, action === "copies" ? 201 : 200, result, { "Set-Cookie": cookie });
    } else {
      const params = { store, boardId: id, actorId: user.id, sessionId: session.sessionId };
      if (method === "GET") {
        json(response, 200, await listPublications(params));
      } else {
        const input = await read(request);
        if (!valid(input)) throw new CommandError("BAD_INPUT", "invalid publication command");
        const result = await withBoardLock(id, () => runPublicationCommand({
          ...params, input, supportsTiming: request.headers?.["x-remo-tour-schema"] === "2",
        }));
        json(response, ["prepare", "activate"].includes(input.action) ? 201 : 200, result);
      }
    }
  } catch (error) {
    if (!(error instanceof CommandError)) {
      // A driver error may contain the rejected row. Never log feedback payloads.
      if (feedback) throw new Error("tour feedback command failed");
      throw error;
    }
    if (error.status === 429) response.setHeader("Retry-After", String(error.retryAfter ?? 60));
    if (error.code === "PLAN_LIMIT") planLimitResponse(response, error.problem);
    else json(response, error.status, { error: error.code, message: error.message, stepId: error.stepId });
  }
  return true;
}
