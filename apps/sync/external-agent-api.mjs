import { isStage } from "./stage.mjs";
import { createHash, randomBytes } from "node:crypto";
import { CommandError } from "./command-error.mjs";
import { applyBoardCommand, withBoardLock } from "./commands-api.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { pathSegments } from "./http-boundary.mjs";
import { accessForBoard, fail, json, sessionFromRequest } from "./iam-http.mjs";
import { projectWidgets } from "./project.mjs";

const grantResponse = (row) => ({
  id: row.id,
  mode: row.mode,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at ?? null,
});

function hashOf(secret) {
  return createHash("sha256").update(secret).digest();
}

function hasRoomAuthority(resolved) {
  return resolved?.access?.allowed && resolved.access.capabilities.includes("board.manage") &&
    resolved.access.capabilities.includes("board.edit");
}

async function manageGrant({ store, request, response, parts }) {
  const [, boardId, , id] = parts;
  const session = await sessionFromRequest(request, store);
  if (!session) return fail(response, 401, "AUTH_REQUIRED", "sign in to manage room access");
  const resolved = await accessForBoard({ store, boardId, userId: session.user.id });
  if (!resolved?.access?.allowed) {
    return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "room not found");
  }
  if (!hasRoomAuthority(resolved)) {
    return fail(response, 403, "FORBIDDEN", "only a room manager with edit access can manage grants");
  }
  const orgId = resolved.facts.board.orgId;
  const audit = (action, subject) => store.recordAudit({
    actorId: session.user.id, actorType: "user", sessionId: session.sessionId,
    orgId, boardId, action, subject,
  });
  if (request.method === "GET" && !id) {
    return json(response, 200, { grants: (await store.listExternalAgentGrants(boardId)).map(grantResponse) });
  }
  if (request.method === "POST" && !id) {
    const body = await readJsonBodyResult(request);
    if (!body.ok) return fail(response, body.error === "TOO_LARGE" ? 413 : 400, body.error, "expected a JSON body");
    const { mode, expiresInMinutes = 60 } = body.value ?? {};
    if (!["append", "read_append"].includes(mode) ||
      !Number.isInteger(expiresInMinutes) || expiresInMinutes < 1 || expiresInMinutes > 1440) {
      return fail(response, 422, "BAD_INPUT", "choose a grant mode and an expiration between 1 and 1440 minutes");
    }
    const secret = `remo_room_${randomBytes(32).toString("base64url")}`;
    const row = await store.createExternalAgentGrant({
      orgId, boardId, issuerId: session.user.id, hash: hashOf(secret), mode, minutes: expiresInMinutes,
    });
    await audit("external_agent.grant.created", row.id);
    return json(response, 201, { grant: grantResponse(row), secret });
  }
  if (request.method === "DELETE" && id) {
    const revoked = await withBoardLock(boardId, () => store.revokeExternalAgentGrant(boardId, id));
    if (!revoked) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "grant not found");
    await audit("external_agent.grant.revoked", id);
    return json(response, 200, { ok: true });
  }
  return fail(response, 405, "METHOD_NOT_ALLOWED", "unsupported grant operation");
}

async function authorizeGrant(store, hash) {
  const grant = await store.findExternalAgentGrant(hash);
  if (!grant) {
    throw new CommandError("ROOM_GRANT_INVALID", "the room grant is missing, expired or revoked", 401);
  }
  const resolved = await accessForBoard({ store, boardId: grant.board_id, userId: grant.issuer_id });
  if (!hasRoomAuthority(resolved) || resolved.facts.board.orgId !== grant.org_id) {
    throw new CommandError("FORBIDDEN", "the issuer no longer has access to manage this room", 403);
  }
  return grant;
}

async function handleGrantRequest({ store, request, response, url, parts }) {
  const reading = parts[1] === "objects";
  if (request.method !== (reading ? "GET" : "POST")) {
    return fail(response, 405, "METHOD_NOT_ALLOWED", reading ? "use GET" : "use POST");
  }
  const authorization = request.headers.authorization ?? "";
  const credential = isStage() && /^Basic /i.test(authorization)
    ? `Bearer ${request.headers["x-remo-room-token"] ?? ""}`
    : authorization;
  const secret = /^Bearer (remo_room_[A-Za-z0-9_-]{43})$/i.exec(credential)?.[1];
  if (!secret) return fail(response, 401, "ROOM_GRANT_INVALID", "send a room grant bearer token");

  const hash = hashOf(secret);
  const orgId = await store.externalAgentOrg(hash);
  if (!orgId) {
    return fail(response, 401, "ROOM_GRANT_INVALID", "the room grant is missing, expired or revoked");
  }
  return store.withTenant(orgId, async () => {
    const initial = await authorizeGrant(store, hash);
    const boardId = initial.board_id;
    const audit = (action, subject) => store.recordAudit({
      actorId: initial.id, actorType: "external_agent", orgId, boardId, action, subject,
    });
    if (reading) {
      if (initial.mode !== "read_append") {
        return fail(response, 403, "SCOPE_REQUIRED", "the room grant does not allow reading");
      }
      const cursor = url.searchParams.get("cursor");
      const limit = Number(url.searchParams.get("limit") ?? 100);
      if ((cursor !== null && (!cursor || cursor.length > 200 || cursor.includes("\0"))) ||
        !Number.isInteger(limit) || limit < 1 || limit > 200) {
        return fail(response, 422, "BAD_INPUT", "invalid object page");
      }
      // The persisted projection refreshes asynchronously. Use its same view over the
      // live document so a colleague's most recent changes are immediately visible.
      const doc = await store.roomDocument(boardId);
      const ids = [...doc.getMap("widgets").keys()]
        .filter((id) => cursor === null || id > cursor)
        .sort()
        .slice(0, limit + 1);
      const objects = projectWidgets(doc, ids.slice(0, limit)).map(({
        id, type, parentId, x, y, width, height, rotation, title, content, props,
      }) => ({
        id, type, parentId, x, y, width, height, rotation, title, content,
        name: props?.name ?? null, from: props?.startItem ?? null, to: props?.endItem ?? null,
      }));
      await audit("external_agent.objects.read", initial.id);
      return json(response, 200, { objects, nextCursor: ids.length > limit ? ids[limit - 1] : null });
    }

    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !/^[!-~]{1,128}$/.test(idempotencyKey)) {
      return fail(response, 400, "IDEMPOTENCY_KEY_REQUIRED", "send an Idempotency-Key header");
    }
    const body = await readJsonBodyResult(request);
    if (!body.ok) return fail(response, body.error === "TOO_LARGE" ? 413 : 400, body.error, "expected a JSON body");
    const outcome = await withBoardLock(boardId, async () => {
      // Check again after reading the body and waiting for earlier writes or a revoke.
      const grant = await authorizeGrant(store, hash);
      return applyBoardCommand({
        store, orgId, boardId, actor: { type: "external_agent", id: grant.id },
        command: "board.external.append", input: body.value, idempotencyKey,
        capabilities: ["board.edit"], getDocument: (id) => store.roomDocument(id), lock: false,
      });
    });
    await audit("external_agent.objects.append", initial.id);
    return json(response, 200, outcome);
  });
}

export async function handleExternalAgentRoutes({ request, response, url, store }) {
  if (!/^\/(?:external-agent\/|boards\/[^/]+\/external-agent-grants(?:\/|$))/.test(url.pathname)) {
    return false;
  }
  const parts = pathSegments(url);
  const data = parts.length === 2 && parts[0] === "external-agent" &&
    ["append", "objects"].includes(parts[1]);
  const management = parts[0] === "boards" && parts[2] === "external-agent-grants" &&
    (parts.length === 3 || parts.length === 4);
  if (!data && !management) return false;
  response.setHeader("Cache-Control", "no-store");
  if (!store.findExternalAgentGrant) {
    fail(response, 503, "ROOM_GRANT_UNAVAILABLE", "room grants need the database store");
    return true;
  }
  try {
    const input = { request, response, url, store, parts };
    if (data) await handleGrantRequest(input);
    else await manageGrant(input);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    fail(response, error.status, error.code, error.message);
  }
  return true;
}
