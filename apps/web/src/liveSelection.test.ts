import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import type { ContextTargetArgs } from "./canvasTargets";
import { liveIds } from "./liveSelection";
import { menuTargetAt, startMultiSelect, stopMultiSelect } from "./multiSelect";

const box = (id: string, x: number, extra: Partial<Widget> = {}): Widget => ({
  id, type: "sticky_note", parentId: null, x, y: 0, width: 100, height: 100, ...extra,
});

describe("the ids that are still in the room (ADR-364 §6)", () => {
  it("drops what is gone and keeps the array when nothing is", () => {
    const ids = ["a", "b"];
    expect(liveIds(ids, [{ id: "b" }, { id: "a" }])).toBe(ids);
    expect(liveIds(ids, [{ id: "b" }])).toEqual(["b"]);
    expect(liveIds(ids, [])).toEqual([]);
  });
});

describe("a menu while several objects are being chosen (ADR-364 §4)", () => {
  const widgets = [box("a", 0), box("b", 200), box("c", 400, { groupId: "g" }), box("d", 600, { groupId: "g" })];
  const at = (x: number): ContextTargetArgs => ({
    world: { x, y: 0 }, widgets, layouts: new Map(), selectedIds: ["a", "b"], isCardOfKanban: () => false,
    resolve: (id) => widgets.find((widget) => widget.id === id), connector: { tolerance: 8 },
  });

  it("adds the object with its group; without the mode it replaces the selection", () => {
    expect(menuTargetAt(at(400))).toEqual({ kind: "selection", ids: ["c", "d"] });
    startMultiSelect();
    expect(menuTargetAt(at(400))).toEqual({ kind: "selection", ids: ["a", "b", "c", "d"] });
    expect(menuTargetAt(at(0))).toEqual({ kind: "selection", ids: ["a", "b"] });
    expect(menuTargetAt(at(5000))).toEqual({ kind: "selection", ids: ["a", "b"] });
    stopMultiSelect();
  });
});
