import { readFileSync } from "node:fs";
import { buildInfo } from "./build-info.mjs";
import { CommandError } from "./command-error.mjs";
import { readJsonBodyResult } from "./http-body.mjs";
import { json } from "./iam-http.mjs";
import { productName } from "./product-name.mjs";
import { toolsForRoomMode, roomToolContent, validateRoomTool, tourInstructions } from "./room-mcp-tools.mjs";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const instructions = readFileSync(new URL("../../skills/remuka-mcp/SKILL.md", import.meta.url), "utf8")
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();

function rpcError(response, status, id, code, message) {
  return json(response, status, { jsonrpc: "2.0", id, error: { code, message } });
}

function rpcResult(response, id, result) {
  return json(response, 200, { jsonrpc: "2.0", id, result });
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Stateless Streamable HTTP. All operations use the grant resolved for this request. */
export async function handleRoomMcpHttp({
  request, response, publicOrigin, resourceMetadataUrl, authenticate, callTool,
}) {
  response.setHeader("Cache-Control", "no-store");
  if (request.headers.origin !== undefined && request.headers.origin !== publicOrigin) {
    return rpcError(response, 403, null, -32000, "Origin is not allowed");
  }
  let id = null;
  try {
    const principal = await authenticate();
    if (!principal) throw new CommandError("ROOM_GRANT_INVALID", "Room authorization required", 401);
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return rpcError(response, 405, null, -32000, "Use POST");
    }

    const accept = String(request.headers.accept ?? "").toLowerCase().split(",")
      .map((item) => item.split(";")[0].trim());
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      return rpcError(response, 406, null, -32000, "Accept application/json and text/event-stream");
    }
    const mediaType = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") return rpcError(response, 415, null, -32000, "Use application/json");

    const body = await readJsonBodyResult(request, principal.mode === "tour_draft" ? 256 * 1024 : undefined);
    if (!body.ok) {
      return body.error === "TOO_LARGE"
        ? rpcError(response, 413, null, -32000, "Message too large")
        : rpcError(response, 400, null, -32700, "Invalid JSON");
    }
    const message = body.value;
    if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
      ("id" in message && typeof message.id !== "string" && !Number.isSafeInteger(message.id)) ||
      (message.params !== undefined && !isObject(message.params))) {
      return rpcError(response, 400, null, -32600, "Invalid JSON-RPC request");
    }
    const version = request.headers["mcp-protocol-version"];
    if (message.method !== "initialize" && version !== undefined && !VERSIONS.includes(version)) {
      return rpcError(response, 400, null, -32000, "Unsupported MCP protocol version");
    }
    if (!("id" in message)) {
      // Notifications never execute tools, even when sent with a tools/call method.
      if (!message.method.startsWith("notifications/")) {
        return rpcError(response, 400, null, -32600, "Request id required");
      }
      response.writeHead(202);
      return response.end();
    }
    id = message.id;
    const params = message.params ?? {};
    if (message.method === "initialize") {
      if (typeof params.protocolVersion !== "string" || !isObject(params.capabilities) ||
        !isObject(params.clientInfo) || typeof params.clientInfo.name !== "string" ||
        typeof params.clientInfo.version !== "string") {
        return rpcError(response, 200, id, -32602, "Invalid initialize parameters");
      }
      return rpcResult(response, id, {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "remuka", title: productName(), version: buildInfo().version },
        instructions: tourInstructions(principal.mode) ?? instructions,
      });
    }
    if (message.method === "ping") return rpcResult(response, id, {});
    const tools = toolsForRoomMode(principal.mode);
    if (message.method === "tools/list") return rpcResult(response, id, { tools });
    if (message.method !== "tools/call") return rpcError(response, 200, id, -32601, "Method not found");
    if (!tools.some((tool) => tool.name === params.name)) {
      return rpcError(response, 200, id, -32602, "Tool unavailable for this grant");
    }
    const args = params.arguments === undefined ? {} : params.arguments;
    try {
      validateRoomTool(params.name, args);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return rpcError(response, 200, id, -32602, error.message);
    }
    const value = await callTool(principal, params.name, args);
    return rpcResult(response, id, { content: roomToolContent(params.name, value) });
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    if (error.status === 401 && !/^Bearer remo_room_/i.test(request.headers.authorization ?? "") && !request.headers["x-remo-room-token"]) {
      response.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl}"`);
    }
    if (id !== null && [400, 409, 422].includes(error.status)) {
      const step = error.stepId ? ` (step ${error.stepId})` : "";
      return rpcResult(response, id, { isError: true, content: [{ type: "text", text: `${error.code}: ${error.message}${step}` }] });
    }
    return rpcError(response, error.status, id, -32000, error.code);
  }
}
