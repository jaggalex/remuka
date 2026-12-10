const localId = { type: "string", minLength: 1, maxLength: 100, pattern: "^[!-~]+$" };
export const roomTools = [
  {
    name: "append_objects",
    description:
      "Add a single package of new objects to the authorized room. For every object including frames, x and y locate its centre in absolute canvas coordinates. parentId sets membership only. Parent IDs and both connector endpoints must be local IDs of new objects in this request. A room editor can draw a connector to an existing object on the canvas. Use notes, text or shapes as connector endpoints; frames cannot be endpoints. Reuse the same idempotency key and payload when retrying.",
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
      "Read one page of objects from the authorized room. For collaboration, inspect editable and revision before correcting an object. Use nextCursor from the previous page to continue.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "render_view",
    description: "See the room as an image. Omit frameId for the overview, or pass a saved frame ID for detail.",
    inputSchema: { type: "object", properties: { frameId: { type: "string", minLength: 1 } }, additionalProperties: false },
  },
  {
    name: "update_objects",
    description: "Correct this grant's own objects in place. Use saved IDs and revisions from read_objects. Coordinates locate absolute centres. On conflict read again and preserve the human edit.",
    inputSchema: {
      type: "object",
      properties: {
        idempotencyKey: { type: "string", minLength: 1, maxLength: 128, pattern: "^[!-~]+$" },
        objects: { type: "array", minItems: 1, maxItems: 200, items: {
          type: "object", required: ["id", "expectedRevision"], additionalProperties: false,
          properties: {
            id: { type: "string" }, expectedRevision: { type: "string" }, x: { type: "number" },
            y: { type: "number" }, width: { type: "number", exclusiveMinimum: 0 },
            height: { type: "number", exclusiveMinimum: 0 }, content: { type: "string" },
          },
        } },
      },
      required: ["idempotencyKey", "objects"], additionalProperties: false,
    },
  },
];

export function toolsForRoomMode(mode) {
  return roomTools.filter(({ name }) => mode === "collaborate" || name === "append_objects" ||
    (mode === "read_append" && name === "read_objects"));
}

function assertKeys(args, allowedKeys) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new TypeError("Tool arguments must be an object");
  }
  if (Object.keys(args).some((key) => !allowedKeys.includes(key))) {
    throw new TypeError("Unexpected tool argument");
  }
}

/** The domain command also validates the complete append package before applying it. */
export function validateRoomTool(name, args) {
  if (name === "render_view") {
    assertKeys(args, ["frameId"]);
    if (args.frameId !== undefined && (typeof args.frameId !== "string" || !args.frameId || args.frameId.length > 256)) throw new TypeError("Invalid frameId");
    return;
  }
  if (name === "append_objects" || name === "update_objects") {
    assertKeys(args, name === "update_objects" ? ["idempotencyKey", "objects"] : ["idempotencyKey", "objects", "connectors"]);
    if (typeof args.idempotencyKey !== "string" || !/^[!-~]{1,128}$/.test(args.idempotencyKey)) {
      throw new TypeError("idempotencyKey must be 1–128 printable ASCII characters without spaces");
    }
    return;
  }
  if (name === "read_objects") {
    assertKeys(args, ["cursor", "limit"]);
    if (args.cursor !== undefined && (typeof args.cursor !== "string" ||
      !args.cursor || args.cursor.length > 200 || args.cursor.includes("\0"))) {
      throw new TypeError("Invalid cursor");
    }
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200)) {
      throw new TypeError("limit must be an integer from 1 to 200");
    }
    return;
  }
  throw new TypeError("Unknown room tool");
}

export function roomToolContent(name, result) {
  if (name === "render_view") {
    const { data, mimeType, ...view } = result;
    return [{ type: "image", data, mimeType }, { type: "text", text: JSON.stringify(view) }];
  }
  return [{ type: "text", text: JSON.stringify(result) }];
}
