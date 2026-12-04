import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it, vi } from "vitest";
import { handleExternalAgentRoutes } from "./external-agent-api.mjs";
import { runCommand } from "./commands.mjs";
import { hashToken } from "./iam.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const store = (await testDatabaseStore("external room agents"))?.store;
afterAll(() => store?.close());

async function actorWithRoom() {
  const suffix = randomUUID();
  const user = await store.createUser({
    email: `${suffix}@example.test`, name: "Room owner", handle: `owner-${suffix.slice(0, 8)}`,
    passwordHash: "fixture",
  });
  const { org, team } = await store.createOrgWithOwner({
    name: "Workspace", slug: `org-${suffix}`, userId: user.id,
  });
  const boardId = `room-${suffix}`;
  await store.createIamBoard({ id: boardId, orgId: org.id, teamId: team.id, ownerId: user.id, title: "Test" });
  const token = randomUUID();
  await store.createSession({
    userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000),
  });
  return { orgId: org.id, boardId, issuerId: user.id, cookie: `remo_session=${token}` };
}

async function request(method, path, headers = {}, body, tenant) {
  const url = new URL(path, "http://localhost");
  const incoming = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  incoming.method = method;
  incoming.headers = headers;
  const reply = {};
  const response = {
    setHeader() {},
    writeHead(status) { reply.status = status; },
    end(data) { reply.body = JSON.parse(data); },
  };
  await store.withTenant(tenant, () => handleExternalAgentRoutes({
    store, request: incoming, response, url,
  }));
  return reply;
}

(store ? describe : describe.skip)("external room agent API", () => {
  it("applies the room organisation's plan on issue and use, and allows revocation after downgrade", async () => {
    const owner = await actorWithRoom();
    const grants = `/boards/${owner.boardId}/external-agent-grants`;
    const manage = (method, body, path = grants) =>
      request(method, path, { cookie: owner.cookie }, body, owner.orgId);
    vi.stubEnv("REMO_BILLING", "on");
    try {
      expect((await manage("GET")).body.canIssue).toBe(false);
      expect(await manage("POST", { mode: "read_append" })).toMatchObject({
        status: 402, body: { error: "PLAN_FEATURE", feature: "integrations", plan: "free" },
      });
      const sql = (statement) => store.withTenant(owner.orgId, () => store.pool.query(statement, [owner.orgId]));
      await sql(`insert into subscriptions
        (org_id, plan, price_id, amount, currency, interval, status, current_period_start, current_period_end)
        values ($1, 'pro', 'fixture', 100, 'USD', 'month', 'active', now(), now() + interval '1 month')`);
      const made = await manage("POST", { mode: "read_append" });
      expect(made.status).toBe(201);
      const headers = { authorization: `Bearer ${made.body.secret}`, "idempotency-key": "downgrade" };
      expect((await request("GET", "/external-agent/objects", headers)).status).toBe(200);
      await sql("update subscriptions set status = 'suspended' where org_id = $1");
      expect((await request("GET", "/external-agent/objects", headers)).status).toBe(402);
      expect((await request("POST", "/external-agent/append", headers, { objects: [] })).status).toBe(402);
      await sql("update boards set frozen_at = now() where org_id = $1");
      expect((await manage("POST", { mode: "append" })).status).toBe(403);
      const listed = await manage("GET");
      expect(listed.body).toMatchObject({ canIssue: false, requiresUpgrade: true, grants: [{ id: made.body.grant.id }] });
      expect((await manage("DELETE", undefined, `${grants}/${made.body.grant.id}`)).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("isolates grants, supports add then collaboration and closes expired or revoked grants", async () => {
    const owner = await actorWithRoom();
    const other = await actorWithRoom();
    const grants = `/boards/${owner.boardId}/external-agent-grants`;
    const manage = (method, body, path = grants) =>
      request(method, path, { cookie: owner.cookie }, body, owner.orgId);
    const issue = async (mode) => {
      const made = await manage("POST", { mode });
      expect(made.status).toBe(201);
      return made.body;
    };
    const writable = await issue("append");
    const use = (method, path, fixture, body, key = "test-append") => request(method, path, {
      authorization: `Bearer ${fixture.secret}`, "idempotency-key": key,
    }, body);
    const packageInput = {
      objects: [{ id: "feature", type: "sticky_note", x: 40, y: 80, content: "Product map" }],
    };
    expect(await manage("GET")).toMatchObject({
      status: 200, body: { grants: [writable.grant] },
    });
    expect((await request("GET", grants, { cookie: other.cookie }, undefined, owner.orgId)).status)
      .toBe(404);
    expect((await use("GET", "/external-agent/objects", writable)).status).toBe(403);
    const write = await use("POST", "/external-agent/append", writable, packageInput);
    expect(write.status).toBe(200);
    expect((await use("POST", "/external-agent/append", writable, packageInput)).body)
      .toMatchObject({ replayed: true, result: write.body.result });
    expect((await use("POST", "/external-agent/append", writable,
      { ...packageInput, boardId: other.boardId }, "wrong-room")).status)
      .toBe(422);
    expect((await store.roomDocument(other.boardId)).getMap("widgets").size).toBe(0);

    const readable = await issue("read_append");
    const stageHeaders = { authorization: "Basic dGVzdDpwYXNz", "x-remo-room-token": readable.secret };
    try {
      vi.stubEnv("REMO_STAGE", "0");
      expect((await request("GET", "/external-agent/objects", stageHeaders)).status).toBe(401);
      vi.stubEnv("REMO_STAGE", "1");
      expect((await request("GET", "/external-agent/objects", stageHeaders)).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
    await expect.poll(async () => (await use("GET", "/external-agent/objects?limit=1", readable)).body)
      .toMatchObject({ objects: [{ content: "Product map" }], nextCursor: null });
    const doc = await store.withTenant(owner.orgId, () => store.roomDocument(owner.boardId));
    runCommand({
      ydoc: doc, name: "board.item.create", actor: { type: "user", id: owner.issuerId },
      input: { type: "sticky_note", x: 150, y: 80, content: "Added by a colleague" },
    });
    const page = (await use("GET", "/external-agent/objects?limit=1", readable)).body;
    expect(page.objects).toHaveLength(1);
    expect(page.nextCursor).toBe(page.objects[0].id);
    const next = (await use("GET",
      `/external-agent/objects?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`, readable)).body;
    expect([page.objects[0].content, next.objects[0].content].sort())
      .toEqual(["Added by a colleague", "Product map"]);
    expect(next.nextCursor).toBeNull();
    expect((await manage("DELETE", undefined, `${grants}/${writable.grant.id}`)).status).toBe(200);
    expect((await use("POST", "/external-agent/append", writable, packageInput)).status).toBe(401);
    await store.withTenant(owner.orgId, () => store.pool.query(
      "update external_agent_grants set expires_at = now() - interval '1 minute' where id = $1",
      [readable.grant.id],
    ));
    expect((await use("GET", "/external-agent/objects", readable)).status).toBe(401);
    expect(await manage("GET")).toMatchObject({ status: 200, body: { grants: [] } });

    const lostOwner = await issue("read_append");
    await store.withTenant(owner.orgId, () => store.pool.query(
      "update org_memberships set state = 'suspended' where org_id = $1 and user_id = $2",
      [owner.orgId, owner.issuerId],
    ));
    expect((await use("GET", "/external-agent/objects", lostOwner)).status).toBe(403);
  });
});
