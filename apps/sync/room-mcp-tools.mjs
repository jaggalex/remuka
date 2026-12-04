const localId = { type: "string", minLength: 1, maxLength: 100, pattern: "^[!-~]+$" };
export const roomTools = [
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
    throw new TypeError("Tool arguments must be an object");
  }
  if (Object.keys(args).some((key) => !allowedKeys.includes(key))) {
    throw new TypeError("Unexpected tool argument");
  }
}

/** The domain command also validates the complete append package before applying it. */
export function validateRoomTool(name, args) {
  if (name === "append_objects") {
    assertKeys(args, ["idempotencyKey", "objects", "connectors"]);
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
