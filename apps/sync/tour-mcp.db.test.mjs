import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleExternalAgentRoutes } from "./external-agent-api.mjs";
import { runTourCommand, listTours } from "./pg/tours.mjs";
import { startTask, taskCommand } from "./pg/tour-tasks.mjs";
import { handleRoomMcpRoute } from "./room-mcp-route.mjs";
import { buildTestRoomRenderer } from "./test-room-renderer.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const store = (await testDatabaseStore("tour MCP clients"))?.store;
const bridge = fileURLToPath(new URL("../../scripts/mcp-server.mjs", import.meta.url));
let origin;
let server;
let sequence = 0;
const rpc = (method, params = {}) => ({ jsonrpc: "2.0", method, params, id: ++sequence });
const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tour-test", version: "1" } };

beforeAll(async () => {
  if (!store) return;
  buildTestRoomRenderer();
  server = createServer(async (request, response) => {
    const url = new URL(request.url, origin);
    url.pathname = url.pathname.replace(/^\/api/, "");
    const ctx = { request, response, url, store };
    try {
      if (await handleRoomMcpRoute(ctx) || await handleExternalAgentRoutes(ctx)) return;
      response.writeHead(404).end("{}");
    } catch (error) {
      response.writeHead(500).end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  vi.stubEnv("REMO_APP_ORIGIN", origin);
  vi.stubEnv("REMO_BILLING", "off");
});

afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  vi.unstubAllEnvs();
  await store?.close();
});

function http(boardId, token) {
  return async (method, params) => {
    const response = await fetch(origin + "/api/room-mcp/" + boardId, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + token },
      body: JSON.stringify(rpc(method, params)),
    });
    return response.json();
  };
}

function stdio(_boardId, token) {
  const child = spawn(process.execPath, [bridge], {
    env: { REMO_API_URL: origin + "/api", REMO_ROOM_TOKEN: token },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = async (method, params) => {
    const message = rpc(method, params);
    child.stdin.write(JSON.stringify(message) + "\n");
    const response = JSON.parse((await lines.next()).value);
    expect(response.id).toBe(message.id);
    return response;
  };
  send.close = () => child.stdin.end();
  return send;
}

async function fixture() {
  const suffix = randomUUID();
  const { id: actorId } = await store.createUser({
    email: suffix + "@example.test", name: "Owner", handle: "owner-" + suffix.slice(0, 8), passwordHash: "test",
  });
  const { org: { id: orgId }, team } = await store.createOrgWithOwner({ name: "Org", slug: "org-" + suffix, userId: actorId });
  const room = async content => {
    const id = randomUUID();
    await store.createIamBoard({ id, orgId, teamId: team.id, ownerId: actorId, title: content });
    const doc = await store.withTenant(orgId, () => store.roomDocument(id));
    const widgetId = randomUUID();
    doc.getMap("widgets").set(widgetId, { id: widgetId, type: "sticky_note", x: 0, y: 0, width: 180, height: 90, content });
    return { id, widgetId };
  };
  const target = await room("Select objects");
  const source = await room("Frames do not include their contents");
  const denied = await room("Private control text");
  const stepId = randomUUID();
  const step = { stepId, title: "Selection", caption: "Select a note", seconds: 15,
    target: { kind: "widget", widgetId: target.widgetId } };
  const tour = { schema: 1, tourId: randomUUID(), revision: null, title: "Sharing", goal: "Learn", locale: "en",
    order: [stepId], byId: { [stepId]: step } };
  const owner = { orgId, boardId: target.id, actorId, sessionId: null };
  const created = await runTourCommand({
    store, ...owner, authorize: () => orgId, input: { action: "save", requestId: randomUUID(), tour },
  });
  return { target, source, denied, owner, base: created.tour };
}

async function toolContent(client, name, args) {
  const response = await client("tools/call", { name, arguments: args });
  expect(response.error).toBeUndefined();
  expect(response.result.isError, response.result.content?.[0]?.text).not.toBe(true);
  return response.result.content;
}

async function tool(client, name, args) {
  const [item] = await toolContent(client, name, args);
  return JSON.parse(item.text);
}

async function refused(client, name, args) {
  const response = await client("tools/call", { name, arguments: args });
  expect(Boolean(response.error || response.result?.isError)).toBe(true);
  expect(JSON.stringify(response)).not.toContain("Private control text");
}

describe.skipIf(!store)("scoped MCP tour work", () => {
  it("runs two audiences on the same route through HTTP and a separate stdio process", async () => {
    const { owner, target, source, denied, base } = await fixture();
    const tenant = action => store.withTenant(owner.orgId, action);
    const routes = () => tenant(() => listTours(store, owner.orgId, target.id));
    for (const [connect, audience, goal] of [
      [http, "Authors", "Review a selection before issuing a link"],
      [stdio, "Reviewers", "Ask a question on the current step"],
    ]) {
      const task = await tenant(() => startTask(store, { ...owner, baseTourId: base.tourId, baseRevision: base.revision,
        audience, goal, seconds: 15, sourceIds: [source.id] }));
      const ids = { taskId: task.taskId, tourId: task.tourId };
      const author = connect(target.id, task.token);
      const reader = connect(source.id, task.sources[0].token);
      try {
        for (const [client, extra] of [[reader, []], [author, ["read_tour", "validate_tour_draft", "save_tour_draft"]]]) {
          expect((await client("initialize", init)).result.protocolVersion).toBe(init.protocolVersion);
          const names = (await client("tools/list")).result.tools.map(t => t.name);
          expect(names).toEqual(["read_objects", "render_view", ...extra]);
          await refused(client, "append_objects", { idempotencyKey: "a1", objects: [] });
          await refused(client, "update_objects", { idempotencyKey: "a2", objects: [] });
          await refused(client, "publish_tour", ids);
          await refused(client, "read_objects", { boardId: denied.id });
        }
        const wrong = await http(denied.id, task.sources[0].token)("tools/list");
        expect(wrong.error).toMatchObject({ message: "ROOM_GRANT_INVALID" });
        expect(JSON.stringify(wrong)).not.toContain("Private control text");
        const page = await tool(reader, "read_objects", {});
        expect(page.objects).toMatchObject([{ id: source.widgetId, content: "Frames do not include their contents" }]);
        const [image] = await toolContent(reader, "render_view", {});
        expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
        expect(image.data).toMatch(/^iVBORw0KGgo/);
        await refused(reader, "read_tour", ids);
        expect((await tool(author, "read_objects", {})).objects).toMatchObject([{ id: target.widgetId }]);
        const brief = await tool(author, "read_tour", ids);
        expect(brief).toMatchObject({ ...ids, audience, goal, baseRevision: base.revision, sourceIds: [source.id] });
        const draft = { ...brief.base, tourId: ids.tourId, revision: null, title: audience, goal };
        const stepId = draft.order[0];
        draft.byId[stepId].caption = goal;
        const input = { ...ids, baseRevision: brief.baseRevision, draft,
          sourceRefs: [{ boardId: source.id, widgetId: source.widgetId, stepId }] };
        await refused(author, "validate_tour_draft", { ...input,
          sourceRefs: [{ boardId: denied.id, widgetId: denied.widgetId, stepId }] });
        expect(await tool(author, "validate_tour_draft", input)).toMatchObject({ valid: true, seconds: 15 });
        const save = { ...input, idempotencyKey: randomUUID() };
        await refused(reader, "save_tour_draft", save);
        const proposal = await tool(author, "save_tour_draft", save);
        expect(proposal.status).toBe("pending_review");
        expect(await tool(author, "save_tour_draft", save)).toEqual(proposal);
        expect(await routes()).toEqual([base]);
        const review = action => tenant(() => taskCommand(store, { ...owner, input: { action, taskId: task.taskId } }));
        expect((await review("review")).proposal.draft).toEqual(draft);
        await review("cancel");
        await refused(author, "read_tour", ids);
        await refused(reader, "read_objects", {});
      } finally {
        reader.close?.();
        author.close?.();
      }
    }
  }, 30000);
});
