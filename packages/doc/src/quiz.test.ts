import { describe, expect, it } from "vitest";
import { BoardDocument } from "./board";
import { quizSteps } from "./quiz";
import { setWidgetText } from "./text";

const FRAME = "frame-1";

interface CardSpec {
  id: string;
  x: number;
  y: number;
  /** `null` = one-sided, `undefined` = an answer with the id in it. */
  back?: string | null;
  frame?: string;
  type?: "sticky_note" | "shape";
}

function boardOf(...specs: CardSpec[]): BoardDocument {
  const board = new BoardDocument();
  for (const spec of specs) {
    const type = spec.type ?? "sticky_note";
    board.widgets.set(spec.id, {
      id: spec.id,
      type,
      parentId: spec.frame ?? FRAME,
      x: spec.x,
      y: spec.y,
      width: 160,
      height: 180,
    });
    // The back is a shared text materialised by `readWidget`, never a widget field.
    if (type === "sticky_note" && spec.back !== null) {
      setWidgetText(board, spec.id, spec.back ?? `Answer ${spec.id}`, { side: "back" });
    }
  }
  return board;
}

describe("quiz order (ADR-326)", () => {
  it("reads a row from left to right", () => {
    const board = boardOf(
      { id: "right", x: 400, y: 0 },
      { id: "left", x: 0, y: 0 },
      { id: "middle", x: 200, y: 0 },
    );
    expect(quizSteps(board, FRAME).map((step) => step.cardId)).toEqual([
      "left",
      "middle",
      "right",
    ]);
  });

  it("reads rows from top to bottom", () => {
    const board = boardOf(
      { id: "bottom-right", x: 400, y: 400 },
      { id: "top-left", x: 0, y: 0 },
      { id: "bottom-left", x: 0, y: 400 },
      { id: "top-right", x: 400, y: 0 },
    );
    expect(quizSteps(board, FRAME).map((step) => step.cardId)).toEqual([
      "top-left",
      "top-right",
      "bottom-left",
      "bottom-right",
    ]);
  });

  it("keeps a sloppy row together when the centres differ by less than half a card", () => {
    // 180 px cards: the tolerance is 90 px, so a 60 px slip stays in the same row.
    const board = boardOf(
      { id: "second", x: 200, y: 60 },
      { id: "first", x: 0, y: 0 },
    );
    expect(quizSteps(board, FRAME).map((step) => step.cardId)).toEqual(["first", "second"]);
  });

  it("does not join two rows that are closer than a card", () => {
    const board = boardOf(
      { id: "lower", x: 0, y: 200 },
      { id: "upper", x: 0, y: 0 },
    );
    expect(quizSteps(board, FRAME).map((step) => step.cardId)).toEqual(["upper", "lower"]);
  });

  it("skips one-sided notes, other frames and other kinds", () => {
    const board = boardOf(
      { id: "answer", x: 0, y: 0 },
      { id: "blank", x: 200, y: 0, back: "   " },
      { id: "elsewhere", x: 400, y: 0, frame: "frame-2" },
      { id: "picture", x: 600, y: 0, type: "shape" },
    );
    // A shape is not a note at all; the note with a blank back has nothing to reveal.
    expect(quizSteps(board, FRAME).map((step) => step.cardId)).toEqual(["answer"]);
  });

  it("returns nothing for a section without two-sided cards", () => {
    const board = boardOf({ id: "one-sided", x: 0, y: 0, back: null });
    expect(quizSteps(board, FRAME)).toEqual([]);
  });
});
