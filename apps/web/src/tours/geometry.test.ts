import { worldToScreen } from "@remo/canvas";
import { BoardDocument } from "@remo/doc";
import { describe, expect, it } from "vitest";
import { selectionTarget, targetExists, tourCamera, tourFrame, viewportTarget } from "./geometry";

function room() {
  const board = new BoardDocument();
  for (const [id, x] of [["left", -320], ["right", 320]] as const) {
    board.widgets.set(id, {id, type: "frame", parentId: null, x, y: 15, width: 400, height: 300});
  }
  return board;
}

describe("tour target geometry", () => {
  it("records a viewport in world coordinates", () => {
    expect(viewportTarget({ x: 100, y: 200, zoom: 2 }, { width: 800, height: 400 }))
      .toEqual({kind: "rect", x: -100, y: 100, w: 400, h: 200});
  });

  it("keeps a single target live but freezes a multi-selection", () => {
    const board = room();
    const widget = selectionTarget(board, ["left"])!;
    const area = selectionTarget(board, ["left", "right"])!;
    expect(widget).toEqual({kind: "widget", widgetId: "left"});
    expect(area).toEqual({kind: "rect", x: -520, y: -135, w: 1040, h: 300});
    expect(selectionTarget(board, [])).toBeNull();
    board.widgets.set("left", {...board.readWidget("left")!, x: 900});
    expect(tourFrame(board.readWidgets(), widget)?.box.x).toBe(700);
    expect(tourFrame(board.readWidgets(), area)?.box.x).toBe(-520);
    board.widgets.delete("left");
    expect(targetExists(board, widget)).toBe(false);
    expect(tourFrame(board.readWidgets(), widget)).toBeNull();
    expect(targetExists(board, area)).toBe(true);
  });

  it("focuses a merged cell with headers and refuses a missing axis", () => {
    const board = room();
    board.widgets.set("right", {
      ...board.readWidget("right")!,
      layout: {
        kind: "table",
        rows: [{id: "r", title: "R"}],
        columns: [{id: "c1", title: "Left"}, {id: "c2", title: "Right"}],
        spans: [{rowId: "r", columnId: "c1", rowSpan: 1, columnSpan: 2}],
      },
    });
    const cell = {kind: "cell", frameId: "right", columnId: "c1", rowId: "r"} as const;
    const widgets = board.readWidgets();
    const frame = tourFrame(widgets, cell)!;
    expect(targetExists(board, cell)).toBe(true);
    expect(frame.focus!.x).toBeGreaterThan(frame.box.x);
    expect(frame.focus!.y).toBeGreaterThan(frame.box.y);
    expect(frame.focus).toEqual(tourFrame(widgets, {...cell, columnId: "c2"})?.focus);
    const missing = {...cell, columnId: "deleted"};
    expect(targetExists(board, missing)).toBe(false);
    expect(tourFrame(widgets, missing)).toBeNull();
  });

  it("centres an overview above the player controls on either screen", () => {
    const frame = tourFrame(room().readWidgets(), {kind: "overview"})!;
    for (const viewport of [{width: 390, height: 850}, {width: 1440, height: 820}]) {
      const camera = tourCamera(frame, viewport, 200);
      const screen = worldToScreen(camera, {...viewport, x: 0, y: 0}, {x: 0, y: 15});
      expect(screen.y).toBeCloseTo((viewport.height - 200) / 2);
      expect(screen.x).toBe(viewport.width / 2);
    }
  });
});
