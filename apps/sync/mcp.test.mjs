import { CONNECTOR_PACKAGE_ERROR } from "./command-error.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../../scripts/mcp-server.mjs";

describe("MCP façade", () => {
  it("initializes and lists tools", async () => {
    const init = await handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    expect(init.result.serverInfo.name).toBe("remuka");
    expect(init.result.serverInfo.title).toBe("Remuka");
    expect(init.result.capabilities.tools).toBeTruthy();

    const list = await handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.result.tools.map((tool) => tool.name);
    expect(names).toContain("list_boards");
    expect(names).toContain("create_cards_change_set");
    expect(names).toContain("create_connector_change_set");
    expect(names).toContain("set_connector_change_set");
    expect(names).toContain("cancel_change_set");
    expect(names).not.toContain("append_objects");
    expect(names).not.toContain("read_objects");
  });

  it("wraps tool results and errors in MCP content", async () => {
    const ok = await handleRequest(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_boards", arguments: {} } },
      { callToolImpl: async () => ({ boards: [] }) },
    );
    expect(ok.result.isError).toBe(false);
    expect(ok.result.content[0].text).toContain('"boards"');

    const failed = await handleRequest(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x", arguments: {} } },
      {
        callToolImpl: async () => {
          throw new Error("no token");
        },
      },
    );
    expect(failed.result.isError).toBe(true);
    expect(failed.result.content[0].text).toContain("no token");
  });

  it("rejects an unknown method", async () => {
    const response = await handleRequest({ jsonrpc: "2.0", id: 5, method: "nope" });
    expect(response.error.code).toBe(-32601);
  });
});

describe("MCP room grant", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function connect(...responses) {
    vi.resetModules();
    vi.stubEnv("REMO_ROOM_TOKEN", "room-test-secret");
    vi.stubEnv("REMO_AGENT_TOKEN", "");
    vi.stubEnv("REMO_API_URL", "https://boards.example.test/api/");
    const fetch = vi.fn();
    for (const [body, status = 200] of responses) {
      fetch.mockResolvedValueOnce(Response.json(body, { status }));
    }
    vi.stubGlobal("fetch", fetch);
    const { handleRequest } = await import("../../scripts/mcp-server.mjs");
    const request = (method, params) => handleRequest({ jsonrpc: "2.0", id: 1, method, params });
    const call = (name, args) => request("tools/call", { name, arguments: args });
    return { fetch, request, call };
  }

  it("sends the stage edge and room credentials separately over HTTPS", async () => {
    vi.stubEnv("REMO_STAGE_HTTP_AUTH", "tester:fixture");
    const { fetch, call } = await connect([{ objects: [], nextCursor: null }]);
    await call("read_objects", {});
    expect(fetch).toHaveBeenCalledWith("https://boards.example.test/api/external-agent/objects",
      expect.objectContaining({ redirect: "error", headers: expect.objectContaining({
        Authorization: `Basic ${Buffer.from("tester:fixture").toString("base64")}`,
        "X-Remo-Room-Token": "room-test-secret",
      }) }));
  });

  it("keeps the stage credentials off a plaintext connection", async () => {
    vi.stubEnv("REMO_STAGE_HTTP_AUTH", "tester:fixture");
    const { fetch } = await connect();
    vi.stubEnv("REMO_API_URL", "http://boards.example.test/api");
    vi.resetModules();
    const { handleRequest } = await import("../../scripts/mcp-server.mjs");
    const response = await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "read_objects", arguments: {} } });
    expect(response.result.isError).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses only the room tools and maps append and paginated reads to the grant API", async () => {
    const { fetch, request, call } = await connect(
      [{ mode: "collaborate" }],
      [{ result: { ids: { map: "frame-1", leaf: "sticky-1" }, connectorIds: [] }, version: 3 }],
      [{ objects: [{ id: "frame-1" }], nextCursor: "next&a?" }],
      [{ objects: [], nextCursor: null }],
    );
    const tools = await request("tools/list");
    expect(tools.result.tools.map(({ name }) => name)).toEqual(["append_objects", "read_objects", "render_view", "update_objects"]);

    const objects = [
      { id: "map", type: "frame", x: 0, y: 0, title: "Product feature map" },
      { id: "leaf", type: "sticky_note", x: 80, y: 90, parentId: "map", content: "Research" },
    ];
    const written = await call("append_objects", { idempotencyKey: "seed-1", objects });
    expect(written.result.isError).toBe(false);
    expect(JSON.parse(written.result.content[0].text).result.ids.leaf).toBe("sticky-1");
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      "https://boards.example.test/api/external-agent/append",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        body: JSON.stringify({ objects }),
        headers: expect.objectContaining({
          Authorization: "Bearer room-test-secret",
          "Idempotency-Key": "seed-1",
        }),
      }),
    );

    const page = await call("read_objects", { limit: 1 });
    const { nextCursor } = JSON.parse(page.result.content[0].text);
    await call("read_objects", { cursor: nextCursor, limit: 1 });
    expect(fetch.mock.calls.slice(2).map(([url]) => url)).toEqual([
      "https://boards.example.test/api/external-agent/objects?limit=1",
      "https://boards.example.test/api/external-agent/objects?cursor=next%26a%3F&limit=1",
    ]);
  });

  it("shows a known remediation for a connector outside the append package", async () => {
    const { call } = await connect(
      [{ error: "BAD_INPUT", message: CONNECTOR_PACKAGE_ERROR }, 422],
      [{ error: "BAD_INPUT", message: "room-test-secret" }, 422],
    );
    const args = {
      idempotencyKey: "link", objects: [{ id: "risk", type: "sticky_note", x: 0, y: 0 }],
      connectors: [{ from: "risk", to: "existing" }],
    };
    const refusal = await call("append_objects", args);
    expect(refusal.result.isError).toBe(true);
    expect(refusal.result.content[0].text).toContain(CONNECTOR_PACKAGE_ERROR);
    const unexpected = await call("append_objects", args);
    expect(unexpected.result.content[0].text).not.toContain("room-test-secret");
  });

  it("blocks board selection and agent-tool calls and reports a read refusal from the server", async () => {
    const { fetch, call } = await connect([{ error: "ROOM_GRANT_READ_REQUIRED", message: "room-test-secret" }, 403]);
    for (const [name, args] of [
      ["list_boards", {}],
      ["read_objects", { boardId: "another-board" }],
      ["append_objects", { idempotencyKey: "bad\nkey", objects: [] }],
    ]) {
      expect((await call(name, args)).result.isError).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
    const read = await call("read_objects");
    expect(read.result.isError).toBe(true);
    expect(read.result.content[0].text).toContain("HTTP 403");
    expect(read.result.content[0].text).not.toContain("room-test-secret");
  });
});
