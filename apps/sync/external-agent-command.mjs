import { createHash } from "node:crypto";
import { creationLayers, withLayer } from "@remo/model/stacking";
import { CommandError, CONNECTOR_PACKAGE_ERROR } from "./command-error.mjs";
import { Y } from "./y.mjs";

const LOCAL_ID = /^[!-~]{1,100}$/;
const ITEM_FIELDS = new Set([
  "id", "type", "x", "y", "width", "height", "content", "parentId", "title", "name", "style",
]);
const LINK_FIELDS = new Set(["from", "to", "routing", "arrow"]);
const TYPES = new Set(["frame", "sticky_note", "text", "shape"]);
export const MAX_BATCH = 200;

function bad(message) {
  throw new CommandError("BAD_INPUT", message);
}

function knownFields(input, allowed) {
  return input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).every((key) => allowed.has(key));
}

export function externalAppendCommand(runCommand) {
  return {
    capabilities: ["board.edit"],
    validate(input) {
      if (!input || typeof input !== "object" || Object.keys(input).some((key) =>
        !["objects", "connectors"].includes(key))) bad("expected objects and optional connectors");
      const { objects, connectors = [] } = input;
      if (!Array.isArray(objects) || !objects.length || objects.length > MAX_BATCH ||
        !Array.isArray(connectors) || connectors.length > MAX_BATCH) {
        bad("send 1 to 200 objects and up to 200 connectors");
      }
      const types = new Map();
      for (const item of objects) {
        if (!knownFields(item, ITEM_FIELDS) || typeof item.id !== "string" ||
          !LOCAL_ID.test(item.id) || types.has(item.id) || !TYPES.has(item.type)) {
          bad("objects need supported types and unique local IDs");
        }
        types.set(item.id, item.type);
      }
      for (const { id, type, parentId } of objects) {
        if (parentId !== undefined &&
          (id === parentId || type === "frame" || types.get(parentId) !== "frame")) {
          bad("parentId must refer to a frame in this package, and frames cannot be nested");
        }
      }
      for (const connector of connectors) {
        if (!knownFields(connector, LINK_FIELDS)) bad("connector fields are invalid");
        if (!types.has(connector.from) || !types.has(connector.to)) bad(CONNECTOR_PACKAGE_ERROR);
      }
      return { objects, connectors };
    },
    apply({ ydoc, input, actor, objectId }) {
      if (actor.type !== "external_agent") {
        throw new CommandError("FORBIDDEN", "this command requires a room agent grant", 403);
      }
      // The command log is recorded after room durability. Keep a receipt in the same
      // room update so a lost database acknowledgement can safely be retried.
      const receipts = ydoc.getMap("externalAppendReceipts");
      const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
      const receipt = receipts.get(objectId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) {
          throw new CommandError("IDEMPOTENCY_CONFLICT", "this key belongs to another package", 409);
        }
        return receipt.result;
      }

      const staged = new Y.Doc();
      try {
        const ids = Object.fromEntries(input.objects.map(({ id }, index) => [id, `${objectId}_${index}`]));
        // The normal creation commands check geometry, endpoints, parent frames and
        // duplicates. Run them on a detached document since Yjs cannot roll back.
        const ordered = [
          ...input.objects.filter(({ type }) => type === "frame"),
          ...input.objects.filter(({ type }) => type !== "frame"),
        ];
        for (const { id, parentId, ...item } of ordered) {
          runCommand({
            ydoc: staged, name: "board.item.create", objectId: ids[id], actor,
            input: {
              ...item,
              ...(item.type === "frame" && item.title === undefined ? { title: item.content } : {}),
              ...(parentId === undefined ? {} : { parentId: ids[parentId] }),
            },
          });
        }
        const connectorIds = input.connectors.map(({ from, to, ...connector }, index) =>
          runCommand({
            ydoc: staged, name: "board.connector.create", objectId: `${objectId}_conn_${index}`, actor,
            input: { ...connector, from: ids[from], to: ids[to] },
          }).result.id);
        const widgets = ydoc.getMap("widgets");
        const texts = ydoc.getMap("texts");
        const stagedTexts = staged.getMap("texts");
        const added = [...staged.getMap("widgets").values()];
        if (added.some(({ id }) => widgets.has(id))) {
          throw new CommandError("OBJECT_EXISTS", "a package object already exists", 409);
        }
        const layers = creationLayers({ widgets }, added);
        const result = { ids, connectorIds };
        ydoc.transact(() => {
          for (const widget of added) {
            widgets.set(widget.id, withLayer(widget, layers.get(widget.id)));
            const value = stagedTexts.get(widget.id);
            if (value) texts.set(widget.id, value.clone());
          }
          receipts.set(objectId, { fingerprint, result });
        });
        return result;
      } finally {
        staged.destroy();
      }
    },
    events({ result, input }) {
      return [
        ...input.objects.map(({ id, type }) => ({
          type: "board.item.created",
          subject: result.ids[id],
          payload: { objectType: type },
        })),
        ...input.connectors.map(({ from, to }, index) => ({
          type: "board.connector.created",
          subject: result.connectorIds[index],
          payload: { from: result.ids[from], to: result.ids[to] },
        })),
      ];
    },
  };
}
