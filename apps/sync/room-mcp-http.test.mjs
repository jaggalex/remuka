import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { CommandError } from "./command-error.mjs";
import { handleRoomMcpHttp } from "./room-mcp-http.mjs";

const origin = "https://boards.example.test";
const metadata = origin + "/api/room-mcp-oauth/resource/board-1";
const principal = { mode: "read_append", id: "grant-1" };
const request = (method, params = {}) => ({ jsonrpc: "2.0", method, id: 2, params });

async function post(message, overrides = {}) {
  const incoming = Readable.from([Buffer.from(
    typeof message === "string" ? message : JSON.stringify(message),
  )]);
  incoming.method = overrides.method ?? "POST";
  incoming.headers = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json; charset=utf-8",
    ...overrides.headers,
  };
  const reply = { headers: {} };
  const response = {
    setHeader(name, value) { reply.headers[name] = value; },
    writeHead(status, headers) { reply.status = status; Object.assign(reply.headers, headers); },
    end(body) { if (body) reply.body = JSON.parse(body); },
  };
  await handleRoomMcpHttp({
    request: incoming, response, publicOrigin: origin, resourceMetadataUrl: metadata,
    authenticate: overrides.authenticate ?? (() => principal), callTool: overrides.callTool,
  });
  return reply;
}

describe("room MCP over HTTP", () => {
  it("negotiates the protocol and supplies the canonical room skill", async () => {
    const client = { capabilities: {}, clientInfo: { name: "test", version: "1" } };
    for (const [proposed, agreed] of [["2025-06-18", "2025-06-18"], ["unknown", "2025-11-25"]]) {
      const result = await post(request("initialize", { ...client, protocolVersion: proposed }));
      expect(result.status).toBe(200);
      expect(result.body.result).toMatchObject({ protocolVersion: agreed, capabilities: { tools: {} } });
      expect(result.body.result.instructions).toContain("absolute centre");
    }
    const ready = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(ready.status).toBe(202);
    expect(ready.body).toBeUndefined();
    const get = await post({}, { method: "GET" });
    expect(get).toMatchObject({ status: 405, headers: { Allow: "POST" } });
    expect((await post(request("ping"))).body.result).toEqual({});
  });

  it("requires a fresh room authorization even for metadata methods, and advertises OAuth", async () => {
    const authenticate = vi.fn().mockReturnValueOnce(principal).mockImplementation(() => {
      throw new CommandError("ROOM_GRANT_INVALID", "Revoked", 401);
    });
    expect((await post(request("tools/list"), { authenticate })).body.result.tools).toHaveLength(2);
    const denied = await post(request("tools/list"), { authenticate });
    expect(denied).toMatchObject({ status: 401, headers: {
      "Cache-Control": "no-store", "WWW-Authenticate": `Bearer resource_metadata="${metadata}"`,
    } });
    expect(authenticate).toHaveBeenCalledTimes(2);
  });

  it("advertises append only for an append grant and rejects other tools before dispatch", async () => {
    const append = { authenticate: () => ({ mode: "append" }), callTool: vi.fn() };
    expect((await post(request("tools/list"), append)).body.result.tools.map((tool) => tool.name))
      .toEqual(["append_objects"]);
    for (const name of ["read_objects", "get_change_set", "nope"]) {
      expect((await post(request("tools/call", { name }), append)).body.error.code).toBe(-32602);
    }
    expect(append.callTool).not.toHaveBeenCalled();
  });

  it("delivers a native image with view metadata on a collaboration grant", async () => {
    const view = { data: "aGVsbG8=", mimeType: "image/png", revision: "v1", width: 120, height: 80 };
    const options = { authenticate: () => ({ mode: "collaborate" }), callTool: vi.fn().mockResolvedValue(view) };
    const result = await post(request("tools/call", { name: "render_view", arguments: { frameId: "frame" } }), options);
    expect(result.body.result.content[0]).toEqual({ type: "image", data: view.data, mimeType: "image/png" });
    expect(JSON.parse(result.body.result.content[1].text)).toEqual({ width: 120, height: 80, revision: "v1" });
    const legacy = await post(request("tools/call", { name: "render_view" }), { callTool: options.callTool });
    expect(legacy.body.error.code).toBe(-32602);
    expect(options.callTool).toHaveBeenCalledTimes(1);
  });

  it("dispatches validated arguments with the requesting principal and returns a tool result", async () => {
    const callTool = vi.fn().mockResolvedValue({ objects: [], nextCursor: null });
    const args = { limit: 1 };
    const result = await post(request("tools/call", { name: "read_objects", arguments: args }), { callTool });
    expect(callTool).toHaveBeenCalledWith(principal, "read_objects", args);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual({ objects: [], nextCursor: null });
    const bad = await post(request("tools/call", { name: "read_objects", arguments: { boardId: "other" } }), { callTool });
    expect(bad.body.error.code).toBe(-32602);
    expect(callTool).toHaveBeenCalledTimes(1);
    callTool.mockRejectedValueOnce(new CommandError("BAD_INPUT", "connector endpoint is invalid"));
    expect((await post(request("tools/call", { name: "append_objects", arguments: {
      idempotencyKey: "seed", objects: [{ id: "a" }],
    } }), { callTool })).body.result.isError).toBe(true);
  });

  it("refuses a foreign origin, malformed messages and unsupported content and versions", async () => {
    const authenticate = vi.fn();
    const foreign = await post(request("ping"), { authenticate, headers: { origin: "https://other.example.test" } });
    expect(foreign.status).toBe(403);
    expect(authenticate).not.toHaveBeenCalled();
    expect((await post(request("ping"), { headers: { origin } })).status).toBe(200);
    expect((await post(request("ping"), { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await post(request("ping"), { headers: { accept: "text/html" } })).status).toBe(406);
    expect((await post(request("ping"), { headers: { "mcp-protocol-version": "bogus" } })).status).toBe(400);
    expect((await post("{")).body.error.code).toBe(-32700);
    expect((await post([request("ping")])).status).toBe(400);
    const callTool = vi.fn();
    expect((await post({ jsonrpc: "2.0", method: "tools/call", params: { name: "append_objects" } },
      { callTool })).status).toBe(400);
    expect(callTool).not.toHaveBeenCalled();
  });
});
