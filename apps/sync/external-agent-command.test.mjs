import { describe, expect, it, vi } from "vitest";
import { runCommand } from "./commands.mjs";
import { Y } from "./y.mjs";

const actor = { type: "external_agent", id: "agent-grant" };
const objects = [
  { id: "left", type: "sticky_note", parentId: "frame", x: 0, y: 0, content: "Streams" },
  { id: "frame", type: "frame", x: 0, y: 0, width: 800, height: 600, content: "Feature map" },
  { id: "right", type: "text", x: 130, y: 110, content: "Feature" },
];
const input = { objects, connectors: [{ from: "left", to: "right" }] };
const append = (ydoc, data = input, overrides = {}) => runCommand({
  ydoc, name: "board.external.append", boardId: "board", input: data,
  actor, idempotencyKey: "batch-1", ...overrides,
});

describe("external room append", () => {
  it("writes the whole package in one update and safely repeats a durable receipt", () => {
    const doc = new Y.Doc();
    const existing = { id: "existing", type: "sticky_note", x: 90, y: 90, z: 50 };
    doc.getMap("widgets").set(existing.id, existing);
    const changed = vi.fn();
    doc.on("update", changed);
    const first = append(doc);
    const widgets = doc.getMap("widgets");
    const { ids, connectorIds } = first.result;
    expect(changed).toHaveBeenCalledTimes(1);
    expect(widgets.size).toBe(5);
    expect(widgets.get(existing.id)).toEqual(existing);
    expect(widgets.get(ids.left).parentId).toBe(ids.frame);
    expect(widgets.get(ids.frame).title).toBe("Feature map");
    expect(doc.getMap("texts").get(ids.left).toString()).toBe("Streams");
    expect(widgets.get(connectorIds[0]).start.item).toBe(ids.left);
    expect(first.events).toHaveLength(4);
    expect(append(doc)).toEqual(first);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(() => append(doc, { objects: objects.slice(1) })).toThrow(/another package/);
    doc.destroy();
  });

  it("discards a package with a late connector failure or a reference outside the batch", () => {
    const doc = new Y.Doc();
    const changed = vi.fn();
    doc.on("update", changed);
    expect(() => append(doc, {
      objects, connectors: [{ from: "left", to: "frame" }],
    })).toThrow(/cannot be a connector endpoint/);
    expect(() => append(doc, {
      objects, connectors: [{ from: "left", to: "elsewhere" }],
    })).toThrow(/this package/);
    expect(() => append(doc, input, { actor: { type: "integration", id: "ordinary" } }))
      .toThrow(/requires a room agent grant/);
    expect(changed).not.toHaveBeenCalled();
    expect(doc.getMap("widgets").size).toBe(0);
    doc.destroy();
  });
});
