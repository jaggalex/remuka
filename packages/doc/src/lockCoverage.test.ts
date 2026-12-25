import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import type { Widget, WidgetType } from "@remo/model";
import * as doc from "./board";
import { BoardDocument, clearContent, createWidget, setLocked, setWidgetText, takesStyle } from "./board";

/**
 * The lock in one list (ADR-040, ADR-107, ADR-367).
 *
 * Every command that changes an object's content, look, links or structure runs on a
 * locked object of every kind and must write nothing at all: not the change, and not an
 * empty record that would cost the person one press of ⌘Z. A new content command belongs
 * here. Moving, stacking, grouping and connecting are allowed on a locked object (ADR-210).
 */
const ID = "x";

function boardWith(type: WidgetType, extra: Partial<Widget> = {}): BoardDocument {
  const board = new BoardDocument();
  const base = { parentId: null, x: 0, y: 0, width: 200, height: 120 } as const;
  createWidget(board, { ...base, id: "a", type: "sticky_note" });
  createWidget(board, { ...base, id: "b", type: "sticky_note", x: 600 });
  createWidget(board, {
    ...base,
    id: ID,
    type,
    x: 300,
    title: type === "card" || type === "frame" ? "Title" : undefined,
    style: { fillColor: "#f4e0a8", fontSize: 20 },
    ...extra,
  } as Widget);
  setWidgetText(board, ID, "Keep me");
  return board;
}

const COLUMNS = { columns: [{ id: "c1", title: "A" }], rows: [{ id: "r1", title: "1" }] };
const KINDS: Record<string, () => BoardDocument> = {
  sticky_note: () => boardWith("sticky_note"),
  shape: () => boardWith("shape"),
  text: () => boardWith("text"),
  card: () => boardWith("card"),
  connector: () => boardWith("connector", { start: { item: "a" }, end: { item: "b" } }),
  image: () => boardWith("image", { fileId: "f", naturalWidth: 50, naturalHeight: 50 }),
  frame: () => boardWith("frame", { layout: { kind: "table", ...COLUMNS, active: true } as Widget["layout"] }),
};

type Run = (board: BoardDocument) => unknown;
const COMMANDS: Record<string, Run> = {
  clearContent: (b) => clearContent(b, [ID]),
  "clearContent back": (b) => clearContent(b, [ID], "back"),
  setWidgetText: (b) => setWidgetText(b, ID, "other"),
  setWidgetDelta: (b) => doc.setWidgetDelta(b, ID, [{ insert: "other" }]),
  setWidgetNotes: (b) => doc.setWidgetNotes(b, ID, "notes"),
  setWidgetName: (b) => doc.setWidgetName(b, ID, "name"),
  setImageAlt: (b) => doc.setImageAlt(b, ID, "alt"),
  setWidgetLink: (b) => doc.setWidgetLink(b, ID, { kind: "url", href: "https://example.com" } as never),
  setWidgetTags: (b) => doc.setWidgetTags(b, ID, ["t"]),
  toggleWidgetTag: (b) => doc.toggleWidgetTag(b, ID, "t"),
  setCardFields: (b) => doc.setCardFields(b, ID, { status: "done" } as never),
  setCardFill: (b) => doc.setCardFill(b, ID, "#cddff8"),
  setFillColor: (b) => doc.setFillColor(b, [ID], "#cddff8"),
  setStickyColor: (b) => doc.setStickyColor(b, [ID], "#cddff8"),
  setTextColor: (b) => doc.setTextColor(b, [ID], "#111111"),
  setShapeStyle: (b) => doc.setShapeStyle(b, [ID], { strokeWidth: 9 }),
  setShapeKind: (b) => doc.setShapeKind(b, [ID], "ellipse"),
  setStickySize: (b) => doc.setStickySize(b, [ID], "L"),
  setElevation: (b) => doc.setElevation(b, [ID], "raised"),
  applyStyleSnapshot: (b) => {
    doc.applyStyleSnapshot(b, [ID], { type: "sticky_note", style: { fillColor: "#cddff8" } });
    doc.applyStyleSnapshot(b, [ID], { type: "connector", style: { strokeColor: "#1a6ad8" } });
  },
  setStickerVisual: (b) => doc.setStickerVisual(b, ID, null),
  setNoteFontSize: (b) => doc.setNoteFontSize(b, [ID], 40),
  setNoteTextAlign: (b) => doc.setNoteTextAlign(b, [ID], "right"),
  setNoteTextVAlign: (b) => doc.setNoteTextVAlign(b, [ID], "bottom"),
  toggleNoteMark: (b) => doc.toggleNoteMark(b, [ID], "bold"),
  clearNoteMarks: (b) => doc.clearNoteMarks(b, [ID]),
  clearTextFormatting: (b) => doc.clearTextFormatting(b, [ID]),
  setLineFormat: (b) => doc.setLineFormat(b, ID, 0, { block: "h1" } as never),
  rotateWidgets: (b) => doc.rotateWidgets(b, [ID], 90),
  setWidgetRotation: (b) => doc.setWidgetRotation(b, [ID], 30),
  setWidgetRects: (b) => doc.setWidgetRects(b, [{ id: ID, x: 1, y: 1, width: 500, height: 500 }]),
  fitImageToNaturalSize: (b) => doc.fitImageToNaturalSize(b, ID),
  deleteWidgets: (b) => doc.deleteWidgets(b, [ID]),
  setConnectorProps: (b) => doc.setConnectorProps(b, [ID], { strokeColor: "#1a6ad8" }),
  setConnectorRouting: (b) => doc.setConnectorRouting(b, [ID], "curved"),
  addConnectorWaypoint: (b) => doc.addConnectorWaypoint(b, ID, 5, 5),
  reattachConnectorEnd: (b) => doc.reattachConnectorEnd(b, ID, "end", "a"),
  swapConnectorEnds: (b) => doc.swapConnectorEnds(b, [ID]),
  addAxis: (b) => doc.addAxis(b, ID, "column", { title: "B" } as never),
  renameAxis: (b) => doc.renameAxis(b, ID, "c1", "B"),
  setTableFill: (b) => doc.setTableFill(b, ID, { kind: "table" } as never, "#cddff8"),
  removeTable: (b) => doc.removeTable(b, ID),
};

describe("a locked object refuses every content command", () => {
  for (const [kind, make] of Object.entries(KINDS)) {
    it(kind, () => {
      for (const [name, run] of Object.entries(COMMANDS)) {
        const board = make();
        setLocked(board, [ID], true);
        const before = Y.encodeStateAsUpdate(board.doc);
        const steps = board.undo.undoStack.length;
        run(board);
        expect(Y.encodeStateAsUpdate(board.doc), `${name} wrote to a locked ${kind}`).toEqual(before);
        expect(board.undo.undoStack.length, `${name} left an undo step on a locked ${kind}`).toBe(steps);
      }
    });
  }
});

describe("clearing text", () => {
  it("clears an unlocked card in one step and writes nothing when there is nothing to clear", () => {
    const board = KINDS.card!();
    const steps = board.undo.undoStack.length;
    clearContent(board, [ID]);
    expect(board.textOf(ID)).toBe("");
    expect(board.readWidget(ID)?.title).toBe("");
    expect(board.undo.undoStack.length).toBe(steps + 1);
    clearContent(board, [ID]);
    expect(board.undo.undoStack.length).toBe(steps + 1);
  });

  it("clears the unlocked half of a mixed selection", () => {
    const board = boardWith("sticky_note");
    setWidgetText(board, "a", "Free");
    setLocked(board, [ID], true);
    clearContent(board, [ID, "a"]);
    expect(board.textOf(ID)).toBe("Keep me");
    expect(board.textOf("a")).toBe("");
  });
});

describe("which objects take a copied style", () => {
  const widget = (type: WidgetType, extra: Partial<Widget> = {}) =>
    ({ id: "w", type, parentId: null, x: 0, y: 0, width: 1, height: 1, ...extra }) as Widget;
  it("passes between lines and objects with text, never to a picture or a locked object", () => {
    const note = { type: "sticky_note" as const, style: {} };
    const line = { type: "connector" as const, style: {} };
    expect(takesStyle(widget("shape"), note)).toBe(true);
    expect(takesStyle(widget("connector"), line)).toBe(true);
    expect(takesStyle(widget("connector"), note)).toBe(true);
    expect(takesStyle(widget("shape"), line)).toBe(true);
    expect(takesStyle(widget("image"), note)).toBe(false);
    expect(takesStyle(widget("frame"), { type: "frame", style: {} })).toBe(false);
    expect(takesStyle(widget("shape", { locked: true }), note)).toBe(false);
  });
});
