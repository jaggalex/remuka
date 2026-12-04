import { featureLimit, planFeatureResponse } from "./billing-guard.mjs";
import { roomMcpOrigin } from "./room-mcp-oauth-state.mjs";
import { kekFromEnv } from "./secrets.mjs";
import { isStage } from "./stage.mjs";
import { createHash, randomBytes } from "node:crypto";
import { CommandError } from "./command-error.mjs";
import { applyBoardCommand, withBoardLock } from "./commands-api.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { pathSegments } from "./http-boundary.mjs";
import { accessForBoard, fail, json, sessionFromRequest } from "./iam-http.mjs";
import { Y } from "./y.mjs";
import { renderRoomView } from "./room-covers.mjs";
import { objectRevision } from "./external-agent-update.mjs";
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

async function grantManager(store, boardId, session, allowRevocationOnly = false) {
  const resolved = await accessForBoard({ store, boardId, userId: session.user.id });
  if (!resolved?.access?.allowed) throw new CommandError("RESOURCE_NOT_AVAILABLE", "room not found", 404);
  if (!hasRoomAuthority(resolved) && !(allowRevocationOnly && resolved.access.canRevokeExternalAgentGrants)) throw new CommandError("FORBIDDEN", "room management and edit access required", 403);
  return resolved;
}

async function requireRoomPlan(store, orgId) {
  const problem = await featureLimit(store, orgId, "integrations");
  if (problem) {
    const error = new CommandError("PLAN_FEATURE", "external agents require a paid organisation plan", 402);
    error.problem = problem;
    throw error;
  }
}

export async function issueRoomGrant({ store, boardId, session, mode = "collaborate", expiresInMinutes, secret, oauthRequestHash }) {
  const { facts } = await grantManager(store, boardId, session);
  const orgId = facts.board.orgId;
  await requireRoomPlan(store, orgId);
  if (mode !== "collaborate" ||
      !Number.isInteger(expiresInMinutes) || expiresInMinutes < 1 || expiresInMinutes > 1440) {
    throw new CommandError("BAD_INPUT", "use collaborate access and an expiration between 1 and 1440 minutes");
  }
  const row = await store.createExternalAgentGrant({
    orgId, boardId, issuerId: session.user.id, hash: hashOf(secret), mode, minutes: expiresInMinutes, oauthRequestHash,
  });
  await store.recordAudit({
    actorId: session.user.id, actorType: "user", sessionId: session.sessionId, orgId, boardId,
    action: "external_agent.grant.created", subject: row.id,
  });
  return grantResponse(row);
}

async function manageGrant({ store, request, response, parts }) {
  const [, boardId, , id] = parts;
  const session = await sessionFromRequest(request, store);
  if (!session) return fail(response, 401, "AUTH_REQUIRED", "sign in to manage room access");
  const manager = await grantManager(store, boardId, session, ["GET", "DELETE"].includes(request.method));
  const orgId = manager.facts.board.orgId;
  const audit = (action, subject) => store.recordAudit({
    actorId: session.user.id, actorType: "user", sessionId: session.sessionId,
    orgId, boardId, action, subject,
  });
  if (request.method === "GET" && !id) {
    const origin = roomMcpOrigin();
    const requiresUpgrade = Boolean(await featureLimit(store, orgId, "integrations"));
    return json(response, 200, {
      remoteUrl: origin && kekFromEnv() ? `${origin}/api/room-mcp/${encodeURIComponent(boardId)}` : null,
      canIssue: hasRoomAuthority(manager) && !requiresUpgrade,
      requiresUpgrade,
      grants: (await store.listExternalAgentGrants(boardId)).map(grantResponse),
    });
  }
  if (request.method === "POST" && !id) {
    const body = await readJsonBodyResult(request);
    if (!body.ok) return fail(response, body.error === "TOO_LARGE" ? 413 : 400, body.error, "expected a JSON body");
    const { mode, expiresInMinutes = 60 } = body.value ?? {};
    const secret = `remo_room_${randomBytes(32).toString("base64url")}`;
    const grant = await issueRoomGrant({ store, boardId, session, mode, expiresInMinutes, secret });
    return json(response, 201, { grant, secret });
  }
  if (request.method === "DELETE" && id) {
    const revoked = await withBoardLock(boardId, () => store.revokeExternalAgentGrant(boardId, id));
    if (!revoked) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "grant not found");
    await audit("external_agent.grant.revoked", id);
    return json(response, 200, { ok: true });
  }
  return fail(response, 405, "METHOD_NOT_ALLOWED", "unsupported grant operation");
}

async function authorizeGrant(store, hash, expectedBoardId) {
  const grant = await store.findExternalAgentGrant(hash);
  if (!grant || (expectedBoardId && grant.board_id !== expectedBoardId)) {
    throw new CommandError("ROOM_GRANT_INVALID", "the room grant is missing, expired or revoked", 401);
  }
  const resolved = await accessForBoard({ store, boardId: grant.board_id, userId: grant.issuer_id });
  if (!hasRoomAuthority(resolved) || resolved.facts.board.orgId !== grant.org_id) {
    throw new CommandError("FORBIDDEN", "the issuer no longer has access to manage this room", 403);
  }
  await requireRoomPlan(store, grant.org_id);
  return grant;
}

async function handleGrantRequest({ store, request, response, url, parts, fileStore }) {
  const operation = parts[1];
  const reading = ["objects", "capabilities"].includes(operation);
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
  const principal = await roomPrincipal(store, hash);
  if (operation === "capabilities") return json(response, 200, { mode: principal.mode });
  const args = { cursor: url.searchParams.get("cursor"), limit: url.searchParams.get("limit") };
  if (!reading) {
    args.idempotencyKey = request.headers["idempotency-key"];
    if (operation !== "render" && (typeof args.idempotencyKey !== "string" || !/^[!-~]{1,128}$/.test(args.idempotencyKey))) {
      return fail(response, 400, "IDEMPOTENCY_KEY_REQUIRED", "send an Idempotency-Key header");
    }
    const body = await readJsonBodyResult(request);
    if (!body.ok) return fail(response, body.error === "TOO_LARGE" ? 413 : 400, body.error, "expected a JSON body");
    args.input = body.value;
  }
  return json(response, 200, await roomOperation(store, principal, operation, args, fileStore));
}

export async function roomPrincipal(store, hash, expectedBoardId) {
  const orgId = await store.externalAgentOrg(hash);
  if (!orgId) throw new CommandError("ROOM_GRANT_INVALID", "the room grant is missing, expired or revoked", 401);
  const grant = await store.withTenant(orgId, () => authorizeGrant(store, hash, expectedBoardId));
  return { hash, orgId, boardId: grant.board_id, mode: grant.mode };
}

export function remoteRoomPrincipal(store, request, boardId) {
  const secret = /^Bearer (remo_mcp_[A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? "")?.[1];
  if (!secret) throw new CommandError("ROOM_GRANT_INVALID", "authorize this MCP room", 401);
  return roomPrincipal(store, hashOf(secret), boardId);
}

const operations = { read_objects: "objects", append_objects: "append", update_objects: "update", render_view: "render" };

export function remoteRoomTool(store, principal, name, args, fileStore) {
  if (!Object.hasOwn(operations, name)) throw new CommandError("BAD_INPUT", "unsupported room tool");
  const { idempotencyKey, ...input } = args;
  return roomOperation(store, principal, operations[name], { ...args, idempotencyKey, input }, fileStore);
}

async function roomOperation(store, { orgId, boardId, hash }, operation, args, fileStore) {
  return store.withTenant(orgId, async () => {
    const initial = await authorizeGrant(store, hash, boardId);
    const audit = (action, subject) => store.recordAudit({
      actorId: initial.id, actorType: "external_agent", orgId, boardId, action, subject,
    });
    if (["render", "update"].includes(operation) && initial.mode !== "collaborate") {
      throw new CommandError("SCOPE_REQUIRED", "this operation requires a collaboration grant", 403);
    }
    if (operation === "render") {
      const input = args.input;
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).some(key => key !== "frameId") ||
          (input.frameId !== undefined && (typeof input.frameId !== "string" || !input.frameId || input.frameId.length > 200))) {
        throw new CommandError("BAD_INPUT", "expected an optional frame ID");
      }
      const doc = await store.roomDocument(boardId);
      const view = await renderRoomView({ state: Y.encodeStateAsUpdate(doc), frameId: input.frameId,
        orgId, boardId, store, fileStore });
      await authorizeGrant(store, hash, boardId);
      await audit("external_agent.room.render", input.frameId ?? boardId);
      return view;
    }
    if (operation === "objects") {
      if (initial.mode === "append") {
        throw new CommandError("SCOPE_REQUIRED", "the room grant does not allow reading", 403);
      }
      const cursor = args.cursor ?? null;
      const limit = Number(args.limit ?? 100);
      if ((cursor !== null && (!cursor || cursor.length > 200 || cursor.includes("\0"))) ||
        !Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new CommandError("BAD_INPUT", "invalid object page");
      }
      // The persisted projection refreshes asynchronously. Use its same view over the
      // live document so a colleague's most recent changes are immediately visible.
      const doc = await store.roomDocument(boardId);
      const ids = [...doc.getMap("widgets").keys()]
        .filter((id) => cursor === null || id > cursor)
        .sort()
        .slice(0, limit + 1);
      const page = ids.slice(0, limit);
      const owned = initial.mode === "collaborate" ? await store.externalAgentOwnedObjects(boardId, initial.id, page) : null;
      const objects = projectWidgets(doc, page).map(({
        id, type, parentId, x, y, width, height, rotation, title, content, props,
      }) => ({
        id, type, parentId, x, y, width, height, rotation, title, content,
        ...(owned ? { editable: owned.has(id), revision: objectRevision(doc, id) } : {}),
        name: props?.name ?? null, from: props?.startItem ?? null, to: props?.endItem ?? null,
      }));
      await audit("external_agent.objects.read", initial.id);
      return { objects, nextCursor: ids.length > limit ? ids[limit - 1] : null };
    }
    const outcome = await withBoardLock(boardId, async () => {
      // Check again after reading the body and waiting for earlier writes or a revoke.
      const grant = await authorizeGrant(store, hash, boardId);
      return applyBoardCommand({
        store, orgId, boardId, actor: { type: "external_agent", id: grant.id },
        command: operation === "update" ? "board.external.update" : "board.external.append", input: args.input, idempotencyKey: args.idempotencyKey,
        capabilities: ["board.edit"], getDocument: (id) => store.roomDocument(id), lock: false,
      });
    });
    await audit("external_agent.objects." + operation, initial.id);
    return outcome;
  });
}

export async function handleExternalAgentRoutes({ request, response, url, store, fileStore }) {
  if (!/^\/(?:external-agent\/|boards\/[^/]+\/external-agent-grants(?:\/|$))/.test(url.pathname)) {
    return false;
  }
  const parts = pathSegments(url);
  const data = parts.length === 2 && parts[0] === "external-agent" &&
    ["append", "objects", "capabilities", "render", "update"].includes(parts[1]);
  const management = parts[0] === "boards" && parts[2] === "external-agent-grants" &&
    (parts.length === 3 || parts.length === 4);
  if (!data && !management) return false;
  response.setHeader("Cache-Control", "no-store");
  if (!store.findExternalAgentGrant) {
    fail(response, 503, "ROOM_GRANT_UNAVAILABLE", "room grants need the database store");
    return true;
  }
  try {
    const input = { request, response, url, store, parts, fileStore };
    if (data) await handleGrantRequest(input);
    else await manageGrant(input);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    if (error.problem) planFeatureResponse(response, error.problem);
    else fail(response, error.status, error.code, error.message);
  }
  return true;
}
