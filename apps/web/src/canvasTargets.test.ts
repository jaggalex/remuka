import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import type { KanbanLayout } from "@remo/canvas";
import { contextTargetAt } from "./canvasTargets";
import { lineAt } from "./hitTolerance";

/**
 * What a right-click acts on.
 *
 * The rule used to be three branches inside `BoardCanvas`: the topmost object, otherwise
 * a kanban band, otherwise the board. It never looked at the selection, so right-clicking
 * one of five selected notes offered the menu for that note alone — while the keys and
 * the panel acted on all five (ADR-058).
 */

const note = (id: string, x: number, y: number, extra: Partial<Widget> = {}): Widget => ({
  id,
  type: "sticky_note",
  parentId: null,
  x,
  y,
  width: 100,
  height: 100,
  ...extra,
});

const args = (widgets: Widget[], selectedIds: string[], point: { x: number; y: number }) => ({
  world: point,
  widgets,
  layouts: new Map(),
  selectedIds,
  isCardOfKanban: () => false,
  lineAt: (hit: Widget | null) => lineAt({
    widgets, layouts: new Map(), isCardOfKanban: () => false,
    widgetById: (id) => widgets.find((widget) => widget.id === id),
  }, point, 1, "mouse", hit, {}),
});

describe("a right-click", () => {
  it("keeps a multi-selection when the click is inside it", () => {
    const widgets = [note("a", 0, 0), note("b", 220, 0), note("c", 440, 0)];
    const target = contextTargetAt(args(widgets, ["a", "b", "c"], { x: 220, y: 0 }));
    expect(target).toEqual({ kind: "selection", ids: ["a", "b", "c"] });
  });

  it("acts on the clicked object when it is outside the selection", () => {
    const widgets = [note("a", 0, 0), note("b", 220, 0)];
    const target = contextTargetAt(args(widgets, ["a"], { x: 220, y: 0 }));
    expect(target).toEqual({ kind: "selection", ids: ["b"] });
  });

  it("keeps the selection when a member of a selected group is clicked", () => {
    const widgets = [
      note("a", 0, 0, { groupId: "g" }),
      note("b", 220, 0, { groupId: "g" }),
      note("c", 440, 0),
    ];
    const target = contextTargetAt(args(widgets, ["a", "b", "c"], { x: 220, y: 0 }));
    expect(target).toEqual({ kind: "selection", ids: ["a", "b", "c"] });
  });

  it("expands to the group when the group is not selected", () => {
    const widgets = [note("a", 0, 0, { groupId: "g" }), note("b", 220, 0, { groupId: "g" })];
    const target = contextTargetAt(args(widgets, [], { x: 0, y: 0 }));
    expect(target).toEqual({ kind: "selection", ids: ["a", "b"] });
  });

  it("falls back to the current selection on empty canvas", () => {
    const widgets = [note("a", 0, 0)];
    const target = contextTargetAt(args(widgets, ["a"], { x: 900, y: 900 }));
    expect(target).toEqual({ kind: "selection", ids: ["a"] });
  });

  it("keeps a multi-selection when one of its connectors is clicked", () => {
    const widgets = [
      note("a", 0, 0),
      note("b", 220, 0),
      {
        id: "line",
        type: "connector" as const,
        parentId: null,
        x: 110,
        y: 0,
        width: 220,
        height: 0,
        start: { item: "a", side: "right" as const },
        end: { item: "b", side: "left" as const },
        connectorShape: "straight" as const,
      },
    ];
    const target = contextTargetAt(args(widgets, ["a", "b", "line"], { x: 110, y: 0 }));
    expect(target).toEqual({ kind: "selection", ids: ["a", "b", "line"] });
  });

  it("takes the line that crosses a section, and what covers the line where something does (ADR-372)", () => {
    const line: Widget = {
      id: "line", type: "connector", parentId: null, x: 200, y: 0, width: 400, height: 0,
      start: { item: "a", side: "right" }, end: { item: "b", side: "left" }, routing: "straight",
    };
    const section = note("frame", 200, 0, { type: "frame", width: 900, height: 400 });
    const widgets = [section, note("a", 0, 0, { parentId: "frame" }), note("b", 400, 0, { parentId: "frame" }), line];
    expect(contextTargetAt(args(widgets, [], { x: 200, y: 0 }))).toEqual({ kind: "selection", ids: ["line"] });
    expect(contextTargetAt(args(widgets, ["line"], { x: 200, y: 0 }))).toEqual({ kind: "selection", ids: ["line"] });
    expect(contextTargetAt(args(widgets, [], { x: 200, y: 60 }))).toEqual({ kind: "selection", ids: ["frame"] });
    const covered = [...widgets, note("over", 200, 0)];
    expect(contextTargetAt(args(covered, [], { x: 200, y: 0 }))).toEqual({ kind: "selection", ids: ["over"] });
  });
});

describe("a right-click inside a kanban (ADR-321 §1, ADR-324 §4)", () => {
  // A hand-made matrix: header 0–50, a 100 px lane strip, one column at 100–400 and
  // one lane at 50–350; nothing else is read by the target resolver.
  const layout = {
    left: 0,
    top: 0,
    width: 400,
    height: 350,
    headerHeight: 50,
    padding: 10,
    laneStrip: 100,
    columns: [{ id: "col0", left: 100, width: 300 }],
    lanes: [{ id: "lane0", top: 50, height: 300 }],
    placements: [],
  } as unknown as KanbanLayout;
  const at = (point: { x: number; y: number }) =>
    contextTargetAt({ ...args([], [], point), layouts: new Map([["k1", layout]]) });

  it("opens the cell's menu in an empty place of a cell", () => {
    expect(at({ x: 250, y: 200 })).toEqual({ kind: "cell", kanbanId: "k1", columnId: "col0", swimlaneId: "lane0" });
  });

  it("keeps the column header and the lane strip their own menus", () => {
    expect(at({ x: 250, y: 20 })).toMatchObject({ kind: "column", columnId: "col0" });
    expect(at({ x: 40, y: 200 })).toMatchObject({ kind: "swimlane", swimlaneId: "lane0" });
  });
});

describe("a right-click on a kanban (ADR-364 §5)", () => {
  const kanban = note("k", 0, 0, { type: "kanban", width: 400, height: 300 });
  const card = note("card", 0, 0, { type: "card", parentId: "k" });
  const layout = {
    left: -200, top: -150, width: 400, height: 300, headerHeight: 40, laneStrip: 100, padding: 0,
    columns: [], lanes: [], placements: [{ cardId: "card", x: 50, y: 40, width: 160, height: 60 }],
  } as unknown as KanbanLayout;
  const at = (point: { x: number; y: number }, selectedIds: string[] = []) => contextTargetAt({
    ...args([kanban, card, note("n", 900, 0)], selectedIds, point),
    layouts: new Map([["k", layout]]),
    isCardOfKanban: (widget) => widget.type === "card",
  });

  it("is a click on an object: the card, or the kanban where nothing smaller stands", () => {
    expect(at({ x: 50, y: 40 })).toEqual({ kind: "selection", ids: ["card"] });
    expect(at({ x: 50, y: 40 }, ["card", "n"])).toEqual({ kind: "selection", ids: ["card", "n"] });
    expect(at({ x: -150, y: -130 })).toEqual({ kind: "selection", ids: ["k"] });
  });
});
