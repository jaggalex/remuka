import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken } from "./iam.mjs";
import { handleRoomMcpOAuth } from "./room-mcp-oauth.mjs";
import { pkceChallenge } from "./room-mcp-oauth-state.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const store = (await testDatabaseStore("OAuth room consent"))?.store;
const origin = "https://boards.example.test";
const prefix = "/room-mcp-oauth";
const redirectUri = "http://127.0.0.1:5349/callback";
afterAll(() => store?.close());
beforeEach(() => {
  vi.stubEnv("REMO_APP_ORIGIN", origin);
  vi.stubEnv("REMO_KEK", randomBytes(32).toString("base64"));
  vi.stubEnv("REMO_BILLING", "off");
});
afterEach(() => vi.unstubAllEnvs());

async function owner() {
  const id = randomUUID();
  const user = await store.createUser({ email: id + "@example.test", name: "Owner",
    handle: id.slice(0, 8), passwordHash: "fixture" });
  const { org, team } = await store.createOrgWithOwner({ name: "Team", slug: "org-" + id, userId: user.id });
  await store.createIamBoard({ id, orgId: org.id, teamId: team.id, ownerId: user.id, title: "Test map" });
  const token = randomUUID();
  await store.createSession({ userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000) });
  return { id, cookie: "remo_session=" + token };
}

async function request(method, path, body, cookie) {
  const form = body instanceof URLSearchParams;
  const req = Readable.from(body ? [Buffer.from(form ? body.toString() : JSON.stringify(body))] : []);
  req.method = method;
  req.headers = { cookie, "content-type": form ? "application/x-www-form-urlencoded" : "application/json" };
  const out = {};
  const response = {
    setHeader() {},
    writeHead(status, headers) { out.status = status; out.headers = headers; },
    end(data) { if (data) out.body = JSON.parse(data); },
  };
  expect(await handleRoomMcpOAuth({ request: req, response, url: new URL(path, origin), store })).toBe(true);
  return out;
}

async function registration() {
  const response = await request("POST", prefix + "/register", { client_name: "Codex", redirect_uris: [redirectUri] });
  expect(response.status).toBe(201);
  return response.body.client_id;
}

async function authorize(id, clientId, extra = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const resource = origin + "/api/room-mcp/" + id;
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, resource,
    response_type: "code", state: "nonce", code_challenge_method: "S256", code_challenge: pkceChallenge(verifier),
    ...extra });
  const response = await request("GET", prefix + "/authorize?" + params);
  const ticket = response.headers.Location && new URL(response.headers.Location).searchParams.get("roomMcpConsent");
  return { response, ticket, verifier, resource };
}

describe.skipIf(!store)("room OAuth for a native client", () => {
  it("binds a manager decision to a single room, client, callback and verifier across two browsers", async () => {
    const room = await owner();
    const clientId = await registration();
    const { ticket, verifier, resource } = await authorize(room.id, clientId);
    const start = await request("GET", prefix + "/consent/" + ticket);
    expect(start.body).toMatchObject({ signedIn: false, canManage: false, canIssue: false, delegated: false });
    expect((await request("GET", prefix + "/result/" + ticket)).body.status).toBe("pending");
    const approval = new URL(start.body.approvalUrl).searchParams.get("roomMcpConsent");
    const path = prefix + "/consent/" + approval;
    expect((await request("GET", path, undefined, room.cookie)).body).toMatchObject({
      canIssue: true, delegated: true, title: "Test map", clientName: "Codex" });
    const data = { decision: "allow", mode: "collaborate", expiresInMinutes: 45 };
    expect((await request("POST", path, data)).status).toBe(401);
    expect((await request("POST", path, data, room.cookie)).body).toEqual({status: "approved"});
    expect((await request("GET", prefix + "/result/" + approval)).status).toBe(403);
    const callback = new URL((await request("GET", prefix + "/result/" + ticket)).body.redirectUri);
    expect(callback.searchParams.get("state")).toBe("nonce");
    const exchange = (extra = {}) => request("POST", prefix + "/token", new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, redirect_uri: redirectUri, resource,
      code: callback.searchParams.get("code"), code_verifier: verifier, ...extra,
    }));
    expect((await exchange({ code_verifier: randomBytes(32).toString("base64url") })).status).toBe(400);
    expect((await exchange({ resource: resource + "-other" })).status).toBe(400);
    expect((await exchange({ redirect_uri: "http://127.0.0.1:8765/callback" })).status).toBe(400);
    expect((await exchange({ client_id: await registration() })).status).toBe(400);
    const results = await Promise.all([exchange(), exchange()]);
    expect(results.map(r => r.status).sort()).toEqual([200,400]);
    const bearer = results.find(r => r.status === 200).body;
    expect(bearer.access_token).toMatch(/^remo_mcp_[A-Za-z0-9_-]{43}$/);
    expect(bearer.scope).toBe("room.collaborate");
    expect((await request("POST", path, data, room.cookie)).body.status).toBe("approved");
    expect((await exchange()).status).toBe(400);
  });

  it("returns only caller-supplied room information before a manager approves", async () => {
    const room = await owner();
    const clientId = await registration();
    for (const id of [room.id, randomUUID()]) {
      const { ticket } = await authorize(id, clientId);
      const lookup = await request("GET", prefix + "/consent/" + ticket);
      expect(lookup.status).toBe(200);
      expect(lookup.body).toMatchObject({ title: id, roomId: id, canManage: false, canIssue: false, signedIn: false });
      expect((await request("GET", prefix + "/result/" + ticket)).body).toEqual({ status: "pending" });
    }
  });

  it("accepts only the registered native callback path or an explicitly configured hosted callback", async () => {
    const clientId = await registration();
    const id = randomUUID();
    expect((await authorize(id, clientId, { redirect_uri: "http://127.0.0.1:5312/callback" })).response.status).toBe(302);
    for (const value of ["http://127.0.0.1:5349/other", "http://127.0.0.1:5349/callback?next=1",
      "http://127.0.0.1:5349/callback#fragment", "http://user@127.0.0.1:5349/callback"]) {
      expect((await authorize(id, clientId, { redirect_uri: value })).response.status).toBe(400);
    }
    const hosted = "https://clients.example.test/oauth/callback";
    const registerHosted = () => request("POST", prefix + "/register", {redirect_uris: [hosted]});
    expect((await registerHosted()).status).toBe(400);
    vi.stubEnv("REMO_MCP_REDIRECT_URIS", hosted);
    const registered = await registerHosted();
    expect(registered.status).toBe(201);
    expect((await authorize(id, registered.body.client_id, { redirect_uri: hosted })).response.status).toBe(302);
    expect((await authorize(id, registered.body.client_id, { redirect_uri: hosted + "/" })).response.status).toBe(400);
  });

  it("keeps denied requests denied and rejects unknown callbacks and scope escalation", async () => {
    const room = await owner();
    const clientId = await registration();
    expect((await authorize(room.id, clientId, { redirect_uri: "https://example.test/elsewhere" })).response.status).toBe(400);
    expect((await authorize(room.id, clientId, { code_challenge_method: "plain" })).response.status).toBe(400);
    for (const scope of ["room.append", "room.tour.source", "room.tour.draft", "room.collaborate room.tour.draft"]) {
      expect((await authorize(room.id, clientId, { scope })).response.status).toBe(400);
    }
    const { ticket } = await authorize(room.id, clientId);
    const path = prefix + "/consent/" + ticket;
    for (const mode of ["read_append", "tour_source", "tour_draft"]) {
      expect((await request("POST", path, {decision: "allow", mode}, room.cookie)).status).toBe(400);
    }
    const denied = await request("POST", path, {decision: "deny"}, room.cookie);
    expect(new URL(denied.body.redirectUri).searchParams.get("error")).toBe("access_denied");
    expect((await request("POST", path, {decision: "allow", mode: "collaborate"}, room.cookie)).body.status).toBe("denied");
    expect((await request("GET", prefix + "/result/" + ticket)).body.status).toBe("denied");
  });
});
