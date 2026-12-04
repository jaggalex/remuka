import { randomBytes } from "node:crypto";
import { featureLimit, planFeatureResponse } from "./billing-guard.mjs";
import { CommandError } from "./command-error.mjs";
import { issueRoomGrant, roomPrincipal } from "./external-agent-api.mjs";
import { readJsonBody } from "./http-body.mjs";
import { hashToken } from "./iam.mjs";
import { accessForBoard, fail, json, sessionFromRequest } from "./iam-http.mjs";
import { boardForResource, consentLifetime, openState, pendingSecret, pkceChallenge,
  registeredCallback, roomMcpOrigin, sealState, validCallback } from "./room-mcp-oauth-state.mjs";

export { roomMcpOrigin };
const base = "/room-mcp-oauth";
const scopes = ["room.collaborate"];
const opaque = () => randomBytes(32).toString("base64url");
const oauthError = (res, error, status = 400) => json(res, status, { error });

function redirect(response, location) {
  response.writeHead(302, { Location: location });
  response.end();
}

function validName(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 80 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

async function register(request, response, origin) {
  const data = await readJsonBody(request, 4096);
  if (!data || !Array.isArray(data.redirect_uris) || data.redirect_uris.length < 1 ||
      data.redirect_uris.length > 3 || !data.redirect_uris.every(uri => validCallback(uri))) {
    return oauthError(response, "invalid_redirect_uri");
  }
  if ((data.token_endpoint_auth_method && data.token_endpoint_auth_method !== "none") ||
      (data.client_name !== undefined && !validName(data.client_name))) {
    return oauthError(response, "invalid_client_metadata");
  }
  const client = { client_name: data.client_name ?? "MCP", redirect_uris: data.redirect_uris };
  return json(response, 201, { ...client, client_id: sealState(client, origin, "client"),
    token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] });
}

function authorization(requestUrl, response, origin) {
  const p = requestUrl.searchParams;
  if (new Set(p.keys()).size !== [...p.keys()].length) return oauthError(response, "invalid_request");
  const clientId = p.get("client_id");
  const client = openState(clientId, origin, "client");
  const callback = p.get("redirect_uri");
  if (!client || !registeredCallback(callback, client.redirect_uris)) return oauthError(response, "invalid_request");
  const resource = p.get("resource");
  const roomId = boardForResource(resource, origin);
  const challenge = p.get("code_challenge");
  const state = p.get("state");
  const requested = (p.get("scope") || scopes.join(" ")).split(/\s+/);
  if (!roomId) return oauthError(response, "invalid_target");
  if (p.get("response_type") !== "code" || p.get("code_challenge_method") !== "S256" ||
      !/^[\w-]{43}$/.test(challenge ?? "") || (state && state.length > 512)) {
    return oauthError(response, "invalid_request");
  }
  if (requested.length !== 1 || requested[0] !== scopes[0]) {
    return oauthError(response, "invalid_scope");
  }
  const ctx = { clientId, clientName: client.client_name, callback, resource, challenge, state,
    roomId, scope: scopes[0], code: opaque(), expires: Date.now() + consentLifetime };
  return redirect(response, consentUrl(origin, ctx, false));
}

function consentUrl(origin, ctx, delegated) {
  const u = new URL("/", origin);
  u.searchParams.set("room", ctx.roomId);
  u.searchParams.set("roomMcpConsent", sealState({ ...ctx, delegated }, origin, "consent"));
  return u.href;
}

function result(ctx, approved) {
  const target = new URL(ctx.callback);
  if (approved) target.searchParams.set("code", ctx.code);
  else target.searchParams.set("error", "access_denied");
  if (ctx.state !== null) target.searchParams.set("state", ctx.state);
  return { status: approved ? "approved" : "denied", redirectUri: target.href };
}

async function consent({ request, response, store }, origin, operation, ticket) {
  const ctx = openState(ticket, origin, "consent");
  if (!ctx || Date.now() >= ctx.expires) return oauthError(response, "expired_request", 410);
  const requestHash = hashToken("room-mcp-request:" + ctx.code);
  const orgId = await store.boardOrg(ctx.roomId);
  return store.withTenant(orgId, async () => {
    if (operation === "result") {
      if (ctx.delegated) return oauthError(response, "access_denied", 403);
      const decision = orgId && await store.oauthRoomDecision(ctx.roomId, requestHash);
      return json(response, 200, decision ? result(ctx, decision.approved) : { status: "pending" });
    }
    const session = await sessionFromRequest(request, store);
    const resolved = orgId && session && await accessForBoard({ store, boardId: ctx.roomId, userId: session.user.id });
    const caps = resolved?.access?.capabilities ?? [];
    const canManage = Boolean(resolved?.access?.allowed && caps.includes("board.manage") && caps.includes("board.edit"));
    const allowedModes = ctx.scope === scopes[0] ? ["collaborate"] : [];
    if (request.method === "GET") {
      const room = canManage && await store.getIamBoard(ctx.roomId);
      return json(response, 200, {
        roomId: ctx.roomId, title: room?.title || ctx.roomId, clientName: ctx.clientName,
        redirectUri: ctx.callback, signedIn: Boolean(session), canManage, delegated: ctx.delegated,
        canIssue: canManage && !(await featureLimit(store, orgId, "integrations")), allowedModes,
        expiresAt: new Date(ctx.expires).toISOString(),
        ...(ctx.delegated ? {} : { approvalUrl: consentUrl(origin, ctx, true) }),
      });
    }
    const data = await readJsonBody(request, 2048);
    if (!data || !["allow", "deny"].includes(data.decision)) return oauthError(response, "invalid_request");
    if (!ctx.delegated && data.decision === "deny" && !canManage) return json(response, 200, result(ctx, false));
    if (!canManage) return fail(response, session ? 403 : 401, session ? "FORBIDDEN" : "AUTH_REQUIRED", "room manager required");
    const approved = data.decision === "allow";
    if (approved && !allowedModes.includes(data.mode ?? "collaborate")) return oauthError(response, "invalid_scope");
    const secret = pendingSecret(ctx.code, ctx.clientId, ctx.callback, ctx.resource, ctx.challenge);
    try {
      if (approved) {
        await issueRoomGrant({ store, boardId: ctx.roomId, session, mode: data.mode,
          expiresInMinutes: data.expiresInMinutes ?? 60, secret, oauthRequestHash: requestHash });
      } else {
        const denied = await store.createExternalAgentGrant({ boardId: ctx.roomId, orgId, issuerId: session.user.id,
          mode: "collaborate", minutes: 1, hash: hashToken(secret), oauthRequestHash: requestHash, denied: true });
        await store.recordAudit({ actorId: session.user.id, actorType: "user", sessionId: session.sessionId,
          orgId, boardId: ctx.roomId, action: "external_agent.grant.revoked", subject: denied.id });
      }
    } catch (error) {
      // A repeated browser submission or a second manager opening the same handoff
      // observes the first committed decision, including after the code was exchanged.
      if (error.code !== "ROOM_OAUTH_DECIDED") throw error;
      const decision = await store.oauthRoomDecision(ctx.roomId, requestHash);
      if (!decision) throw error;
      return json(response, 200, ctx.delegated ? { status: decision.approved ? "approved" : "denied" } : result(ctx, decision.approved));
    }
    return json(response, 200, ctx.delegated ? { status: approved ? "approved" : "denied" } : result(ctx, approved));
  });
}

async function token(request, response, store, origin) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") {
    return oauthError(response, "invalid_request");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) return oauthError(response, "invalid_request", 413);
    chunks.push(chunk);
  }
  const p = new URLSearchParams(Buffer.concat(chunks).toString());
  if (new Set(p.keys()).size !== [...p.keys()].length) return oauthError(response, "invalid_request");
  if (p.get("grant_type") !== "authorization_code") return oauthError(response, "unsupported_grant_type");
  const clientId = p.get("client_id");
  const client = openState(clientId, origin, "client");
  if (!client) return oauthError(response, "invalid_client");
  const callback = p.get("redirect_uri"), code = p.get("code"), verifier = p.get("code_verifier");
  const resource = p.get("resource"), boardId = boardForResource(resource, origin);
  if (!boardId || !registeredCallback(callback, client.redirect_uris) || !/^[\w-]{43}$/.test(code ?? "") ||
      !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier ?? "")) return oauthError(response, "invalid_grant");
  const hash = hashToken(pendingSecret(code, clientId, callback, resource, pkceChallenge(verifier)));
  let orgId;
  try {
    ({ orgId } = await roomPrincipal(store, hash, boardId));
  } catch (error) {
    if (error instanceof CommandError) return oauthError(response, "invalid_grant");
    throw error;
  }
  return store.withTenant(orgId, async () => {
    const token = "remo_mcp_" + opaque();
    const grant = await store.exchangeRoomMcpCode(boardId, hash, hashToken(token));
    if (!grant) return oauthError(response, "invalid_grant");
    return json(response, 200, { access_token: token, token_type: "Bearer",
      scope: grant.mode === "collaborate" ? scopes[0] : grant.mode === "read_append" ? "room.append room.read" : "room.append",
      expires_in: Math.max(0, Math.floor((new Date(grant.expires_at).getTime() - Date.now()) / 1000)) });
  });
}

export async function handleRoomMcpOAuth({ request, response, url, store }) {
  const path = url.pathname;
  const metadata = path === "/.well-known/oauth-authorization-server";
  if (!metadata && !path.startsWith(base + "/")) return false;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  const origin = roomMcpOrigin();
  if (!origin || !process.env.REMO_KEK || !store?.exchangeRoomMcpCode) {
    fail(response, 503, "MCP_UNAVAILABLE", "configure PostgreSQL, the canonical public origin and the installation key");
    return true;
  }
  const host = origin + "/api" + base;
  try {
    if (metadata && request.method === "GET") {
      json(response, 200, { issuer: origin, authorization_endpoint: host + "/authorize",
        token_endpoint: host + "/token", registration_endpoint: host + "/register",
        grant_types_supported: ["authorization_code"], token_endpoint_auth_methods_supported: ["none"],
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], scopes_supported: scopes });
    } else if (path.startsWith(base + "/resource/") && request.method === "GET") {
      const resource = origin + "/api/room-mcp/" + path.slice((base + "/resource/").length);
      if (!boardForResource(resource, origin)) oauthError(response, "invalid_target");
      else json(response, 200, { resource, authorization_servers: [origin], scopes_supported: scopes,
        bearer_methods_supported: ["header"] });
    } else if (path === base + "/authorize" && request.method === "GET") {
      authorization(url, response, origin);
    } else if (path === base + "/register" && request.method === "POST") {
      await register(request, response, origin);
    } else if (path === base + "/token" && request.method === "POST") {
      await token(request, response, store, origin);
    } else {
      const [, root, operation, ticket, ...rest] = path.split("/");
      if (root === base.slice(1) && ticket && !rest.length &&
          (operation === "consent" && ["GET", "POST"].includes(request.method) ||
           operation === "result" && request.method === "GET")) {
        await consent({ request, response, store }, origin, operation, ticket);
      } else oauthError(response, "invalid_request", 404);
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    if (error.problem) planFeatureResponse(response, error.problem);
    else fail(response, error.status, error.code, error.message);
  }
  return true;
}
