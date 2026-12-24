import { describe, expect, it } from "vitest";
import { BoardDocument, createWidget, setLocked } from "@remo/doc";
import { TONE_LEVELS, TONES, type KanbanState, type Widget } from "@remo/model";
import { paintCards, paintedCardFill } from "./cardTone";

const card = (id: string, extra: Partial<Widget> = {}): Widget =>
  ({ id, type: "card", parentId: "k", x: 0, y: 0, width: 100, height: 60, title: id, ...extra }) as Widget;

const blue = TONE_LEVELS[TONES[4]!][600];
const kanbans = {
  k: {
    columns: [{ id: "plain", title: "A" }, { id: "blue", title: "B", accent: blue }],
    swimlanes: [],
    cards: { a: { columnId: "plain" }, b: { columnId: "blue" } },
  },
} as unknown as Record<string, KanbanState>;

function boardWith(...cards: Widget[]): BoardDocument {
  const board = new BoardDocument();
  for (const widget of cards) createWidget(board, widget);
  return board;
}

describe("colour keys on cards", () => {
  it("keeps the row a card shows: its own colour, its column's, or the light one", () => {
    expect(paintedCardFill(card("b"), kanbans)).toBe(TONE_LEVELS[TONES[4]!][300]);
    const board = boardWith(card("a"), card("b"));
    paintCards(board, [card("a")], 0, kanbans);
    paintCards(board, [card("b")], 0, kanbans);
    expect(board.readWidget("a")?.style?.fillColor).toBe(TONE_LEVELS[TONES[0]!][100]);
    expect(board.readWidget("b")?.style?.fillColor).toBe(TONE_LEVELS[TONES[0]!][300]);
  });

  it("paints several cards in one undo step and leaves a locked one alone", () => {
    const board = boardWith(card("a"), card("b"), card("c"));
    setLocked(board, ["c"], true);
    const steps = board.undo.undoStack.length;
    paintCards(board, [card("a"), card("b"), card("c")], 2, kanbans);
    expect(board.undo.undoStack.length).toBe(steps + 1);
    expect(board.readWidget("c")?.style?.fillColor).toBeUndefined();
    board.undoOnce();
    expect(board.readWidget("a")?.style?.fillColor).toBeUndefined();
    expect(board.readWidget("b")?.style?.fillColor).toBeUndefined();
  });
});
