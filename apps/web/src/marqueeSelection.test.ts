import { describe, expect, it } from "vitest";
import { deleteWidgets, moveWidgets, BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { marqueeSelection } from "./marqueeSelection";

/** What the marquee chooses around and inside a section (ADR-379 §2). */

function widget(id: string, type: Widget["type"], x: number, patch: Partial<Widget> = {}): Widget {
  return { id, type, parentId: null, x, y: 0, width: 100, height: 100, ...patch };
}
const line = (id: string, from: string, to: string) =>
  widget(id, "connector", 0, { start: { item: from }, end: { item: to } } as Partial<Widget>);

const frame = widget("frame", "frame", 0, { width: 600, height: 400 });
const a = widget("a", "sticky_note", -150, { parentId: "frame" });
const b = widget("b", "sticky_note", 150, { parentId: "frame" });
const out = widget("out", "sticky_note", 600);
const ALL = { x: -1000, y: -1000, width: 3000, height: 2000 };
const pick = (widgets: Widget[], rect = ALL, before: string[] = []) =>
  marqueeSelection(widgets, rect, before, () => false).sort();

describe("marqueeSelection", () => {
  it("chooses a held section for its contents too", () => {
    expect(pick([frame, a, b, out])).toEqual(["frame", "out"]);
  });

  it("chooses the objects, not the section, when it holds only a part", () => {
    expect(pick([frame, a, b, out], { x: -250, y: -100, width: 500, height: 200 })).toEqual(["a", "b"]);
    expect(pick([frame, a, b, out], { x: -250, y: -100, width: 150, height: 200 })).toEqual(["a"]);
  });

  it("chooses a locked section beside its contents, which stay free to change", () => {
    expect(pick([{ ...frame, locked: true }, a, b])).toEqual(["a", "b", "frame"]);
  });

  it("lets the nearest free section carry inside a locked one", () => {
    const outer = widget("outer", "frame", 0, { width: 900, height: 700, locked: true });
    expect(pick([outer, { ...frame, parentId: "outer" }, a, b])).toEqual(["frame", "outer"]);
    expect(pick([{ ...outer, locked: false }, { ...frame, parentId: "outer" }, a, b])).toEqual(["outer"]);
  });

  it("drops a child chosen earlier once Shift adds its section", () => {
    expect(pick([frame, a, b, out], ALL, ["a"])).toEqual(["frame", "out"]);
  });

  it("keeps the lines between what is chosen, and not those inside one section", () => {
    const lines = [line("inner", "a", "b"), line("across", "a", "out"), line("self", "frame", "out")];
    expect(pick([frame, a, b, out, ...lines])).toEqual(["across", "frame", "out", "self"]);
  });

  it("moves and deletes every object once", () => {
    const board = new BoardDocument();
    board.transact(() => [frame, a, b, out].forEach((item) => board.widgets.set(item.id, item)));
    const ids = pick(board.readWidgets());
    moveWidgets(board, ids.map((id) => ({ id, x: board.readWidget(id)!.x + 10, y: 0 })));
    expect(Object.fromEntries(board.readWidgets().map((item) => [item.id, item.x]))).toEqual({
      frame: 10, a: -140, b: 160, out: 610,
    });
    board.undo.stopCapturing();
    deleteWidgets(board, ids);
    expect(board.readWidgets()).toEqual([]);
    board.undoOnce();
    expect(board.readWidgets()).toHaveLength(4);
  });
});
