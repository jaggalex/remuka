#!/usr/bin/env node
/**
 * A small MCP façade over the agent and room-grant APIs.
 *
 * A room grant is an alternative to an agent key. The server derives access and the
 * target room from the grant itself. No board ID is accepted by the room tools.
 *
 *   REMO_API_URL=https://boards.example.com/api \
 *   REMO_AGENT_TOKEN=remo_agent_… \
 *   node scripts/mcp-server.mjs
 *
 * Transport: newline-delimited JSON-RPC over stdio, as MCP clients launch it.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { BRAND } from "../packages/brand/src/index.mjs";

const API = String(process.env.REMO_API_URL ?? "http://localhost:1234").replace(/\/$/, "");
const AGENT_TOKEN = process.env.REMO_AGENT_TOKEN ?? "";
const ROOM_TOKEN = process.env.REMO_ROOM_TOKEN ?? "";
const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

async function api(path, init = {}) {
  if (ROOM_TOKEN && AGENT_TOKEN) throw new Error("Set only one of REMO_ROOM_TOKEN and REMO_AGENT_TOKEN");
  const token = ROOM_TOKEN || AGENT_TOKEN;
  if (!token) throw new Error("Set REMO_AGENT_TOKEN or REMO_ROOM_TOKEN");
  const stageAuth = ROOM_TOKEN && process.env.REMO_STAGE_HTTP_AUTH;
  if (stageAuth && (new URL(API).protocol !== "https:" || !stageAuth.includes(":"))) {
    throw new Error("Stage access requires an HTTPS API URL and REMO_STAGE_HTTP_AUTH=user:password");
  }
  const response = await fetch(`${API}${path}`, {
    ...init,
    ...(ROOM_TOKEN ? { redirect: "error" } : {}),
    headers: {
      ...(stageAuth
        ? { Authorization: `Basic ${Buffer.from(stageAuth).toString("base64")}`, "X-Remo-Room-Token": token }
        : { Authorization: `Bearer ${token}` }),
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    if (ROOM_TOKEN) {
      if (response.status === 401 && /^Basic\b/i.test(response.headers.get("www-authenticate") ?? "")) {
        throw new Error("Stage HTTP Basic authentication required. Check REMO_STAGE_HTTP_AUTH for this HTTPS stand.");
      }
      const code = typeof body?.error === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(body.error.trim())
        ? ` (${body.error.trim()})`
        : "";
      throw new Error(`Room request failed: HTTP ${response.status}${code}`);
    }
    throw new Error(body?.message ?? body?.error ?? `HTTP ${response.status}`);
  }
  return body;
}

const agentTools = [
  {
    name: "list_boards",
    description: "Boards this agent's owner can open in the agent's organisation.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_skills",
    description: "Published skills in the organisation.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "create_cards_change_set",
    description:
      "Queue a job that turns selected objects into cards. Returns a change set and its task; poll get_change_set for progress. Preview returns an estimate without writing.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string" },
        selectionIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 500,
        },
        targetKind: { type: "string", enum: ["standalone", "kanban"] },
        mode: { type: "string", enum: ["copy", "move"] },
        intent: { type: "string" },
        maxActions: { type: "integer", minimum: 1, maximum: 500 },
        preview: { type: "boolean" },
      },
      required: ["boardId", "selectionIds"],
      additionalProperties: false,
    },
  },
  {
    name: "create_connector_change_set",
    description:
      "Queue a job that joins two objects with a connector. routing is straight, elbow or curved. Preview returns an estimate without writing.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        routing: { type: "string", enum: ["straight", "elbow", "curved"] },
        intent: { type: "string" },
        maxActions: { type: "integer", minimum: 1, maximum: 500 },
        preview: { type: "boolean" },
      },
      required: ["boardId", "from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "set_connector_change_set",
    description:
      "Queue a job that changes a connector's routing or replaces its rigid waypoints. Preview returns an estimate without writing.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string" },
        connectorId: { type: "string" },
        routing: { type: "string", enum: ["straight", "elbow", "curved"] },
        waypoints: {
          type: "array",
          maxItems: 32,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              rigid: { type: "boolean" },
            },
            required: ["x", "y"],
            additionalProperties: false,
          },
        },
        intent: { type: "string" },
        maxActions: { type: "integer", minimum: 1, maximum: 500 },
        preview: { type: "boolean" },
      },
      required: ["boardId", "connectorId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_change_set",
    description: "Status, progress and result of a change set.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "execute_change_set",
    description: "Execute a change set created with preview=true.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_change_set",
    description: "Cancel a queued or running change set.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "resume_change_set",
    description: "Resume a failed or cancelled change set from its processed sources.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

const localId = { type: "string", minLength: 1, maxLength: 100, pattern: "^[!-~]+$" };
const roomTools = [
  {
    name: "append_objects",
    description:
      "Add a single package of new objects to the authorized room. For every object including frames, x and y locate its centre in absolute canvas coordinates. parentId sets membership only. Parent and connector identifiers refer to objects in the same package. Use notes, text or shapes as connector endpoints; frames cannot be endpoints. Reuse the same idempotency key and payload when retrying.",
    inputSchema: {
      type: "object",
      properties: {
        idempotencyKey: { type: "string", minLength: 1, maxLength: 128, pattern: "^[!-~]+$" },
        objects: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              id: localId,
              type: { type: "string", enum: ["frame", "sticky_note", "text", "shape"] },
              x: { type: "number", description: "Absolute canvas X of the object centre." },
              y: { type: "number", description: "Absolute canvas Y of the object centre." },
              width: { type: "number", exclusiveMinimum: 0 },
              height: { type: "number", exclusiveMinimum: 0 },
              content: { type: "string" },
              title: { type: "string" },
              parentId: localId,
            },
            required: ["id", "type", "x", "y"],
            additionalProperties: false,
          },
        },
        connectors: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: { from: localId, to: localId },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["idempotencyKey", "objects"],
      additionalProperties: false,
    },
  },
  {
    name: "read_objects",
    description:
      "Read one page of objects from the authorized room. Requires a Read and append grant. Use nextCursor from the previous page to continue.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
];

function assertKeys(args, allowedKeys) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be an object");
  }
  if (Object.keys(args).some((key) => !allowedKeys.includes(key))) {
    throw new Error("Unexpected tool argument");
  }
}

async function callRoomTool(name, args) {
  if (name === "append_objects") {
    assertKeys(args, ["idempotencyKey", "objects", "connectors"]);
    const { idempotencyKey, objects, connectors } = args;
    if (typeof idempotencyKey !== "string" || !idempotencyKey ||
      idempotencyKey.length > 128 || /[^!-~]/.test(idempotencyKey)) {
      throw new Error("idempotencyKey must be 1–128 printable ASCII characters without spaces");
    }
    return api("/external-agent/append", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ objects, connectors }),
    });
  }
  if (name === "read_objects") {
    assertKeys(args, ["cursor", "limit"]);
    const query = new URLSearchParams();
    if (args.cursor !== undefined) {
      if (typeof args.cursor !== "string" || !args.cursor) throw new Error("Invalid cursor");
      query.set("cursor", args.cursor);
    }
    if (args.limit !== undefined) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200) {
        throw new Error("limit must be an integer from 1 to 200");
      }
      query.set("limit", String(args.limit));
    }
    const suffix = query.size ? `?${query}` : "";
    return api(`/external-agent/objects${suffix}`);
  }
  throw new Error("Unknown room tool");
}

/** Tool handlers are exported for tests and keep the transport below tiny. */
export async function callTool(name, args = {}) {
  if (ROOM_TOKEN) return callRoomTool(name, args);
  if (name === "list_boards") return api("/agent/boards");
  if (name === "list_skills") return api("/agent/skills");
  if (name === "create_cards_change_set") {
    const body = {
      boardId: String(args.boardId ?? ""),
      intent: String(args.intent ?? "Cards from a selection"),
      preview: args.preview === true,
      budget: {
        maxActions: Number(args.maxActions ?? 500),
      },
      operations: [
        {
          op: "create_cards",
          selectionIds: Array.isArray(args.selectionIds) ? args.selectionIds : [],
          target: { kind: args.targetKind === "kanban" ? "kanban" : "standalone" },
          mode: args.mode === "move" ? "move" : "copy",
        },
      ],
    };
    return api("/agent/change-sets", { method: "POST", body: JSON.stringify(body) });
  }
  if (name === "create_connector_change_set") {
    return api("/agent/change-sets", {
      method: "POST",
      body: JSON.stringify({
        boardId: String(args.boardId ?? ""),
        intent: String(args.intent ?? "Connector between two objects"),
        preview: args.preview === true,
        budget: { maxActions: Number(args.maxActions ?? 500) },
        operations: [
          {
            op: "create_connector",
            from: String(args.from ?? ""),
            to: String(args.to ?? ""),
            ...(args.routing ? { routing: args.routing } : {}),
          },
        ],
      }),
    });
  }
  if (name === "set_connector_change_set") {
    const operation = Array.isArray(args.waypoints)
      ? {
          op: "set_connector_waypoints",
          connectorId: String(args.connectorId ?? ""),
          ...(args.routing ? { routing: args.routing } : {}),
          waypoints: args.waypoints,
        }
      : {
          op: "set_connector_routing",
          connectorId: String(args.connectorId ?? ""),
          routing: String(args.routing ?? "elbow"),
        };
    return api("/agent/change-sets", {
      method: "POST",
      body: JSON.stringify({
        boardId: String(args.boardId ?? ""),
        intent: String(args.intent ?? "Change a connector"),
        preview: args.preview === true,
        budget: { maxActions: Number(args.maxActions ?? 500) },
        operations: [operation],
      }),
    });
  }
  if (name === "get_change_set") {
    return api(`/agent/change-sets/${encodeURIComponent(String(args.id ?? ""))}`);
  }
  if (name === "execute_change_set") {
    return api(`/agent/change-sets/${encodeURIComponent(String(args.id ?? ""))}/execute`, {
      method: "POST",
    });
  }
  if (name === "cancel_change_set") {
    return api(`/agent/change-sets/${encodeURIComponent(String(args.id ?? ""))}/cancel`, {
      method: "POST",
    });
  }
  if (name === "resume_change_set") {
    return api(`/agent/change-sets/${encodeURIComponent(String(args.id ?? ""))}/resume`, {
      method: "POST",
    });
  }
  throw new Error(`unknown tool: ${name}`);
}

export async function handleRequest(message, { callToolImpl = callTool } = {}) {
  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
    return { jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "invalid request" } };
  }
  const { id = null, method, params } = message;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "remuka", title: BRAND.name.en, version: VERSION },
      },
    };
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: ROOM_TOKEN ? roomTools : agentTools } };
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    try {
      const result = await callToolImpl(name, args);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `Error: ${error.message}` }],
          isError: true,
        },
      };
    }
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `method not found: ${method}` },
  };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`,
      );
      return;
    }
    const response = await handleRequest(message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}
