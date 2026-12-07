import { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import { deckPaintFor, deckPaintOrDefault } from "./deckPaint";

function frame(id: string): Widget {
  return { id, type: "frame", parentId: null, x: 0, y: 0, width: 1920, height: 1080 };
}

describe("deckPaintFor (ADR-337)", () => {
  it("returns undefined without a theme", () => {
    expect(deckPaintFor(new BoardDocument())).toBeUndefined();
  });

  it("returns undefined for an unknown theme id", () => {
    const board = new BoardDocument();
    board.meta.set("deck_theme", "no-such-theme");
    expect(deckPaintFor(board)).toBeUndefined();
  });

  it("resolves the six palette values and the ordered slide ids", () => {
    const board = new BoardDocument();
    board.meta.set("deck_theme", "graphite");
    board.widgets.set("f1", frame("f1"));
    board.widgets.set("f2", frame("f2"));
    board.presentation.push(["f2", "f1"]);

    const deck = deckPaintFor(board);
    expect(deck).toMatchObject({
      paper: "#26241f",
      surface: "#35322c",
      accent: "#f2b94a",
    });
    expect([...deck!.slideIds]).toEqual(["f2", "f1"]);
  });

  it("uses the implicit all-frames order before the deck is edited", () => {
    const board = new BoardDocument();
    board.meta.set("deck_theme", "mint");
    board.widgets.set("f1", frame("f1"));

    expect([...deckPaintFor(board)!.slideIds]).toEqual(["f1"]);
  });
});

describe("deckPaintOrDefault (ADR-337)", () => {
  it("gives a deck export the Paper theme when the room never chose one", () => {
    const board = new BoardDocument();
    board.widgets.set("f1", frame("f1"));
    expect(deckPaintOrDefault(board)).toMatchObject({
      paper: "#fffdf8",
      surface: "#f3f1ec",
      accent: "#1a6ad8",
    });
    expect([...deckPaintOrDefault(board).slideIds]).toEqual(["f1"]);
  });

  it("keeps the chosen theme instead of replacing it with Paper", () => {
    const board = new BoardDocument();
    board.meta.set("deck_theme", "graphite");
    board.widgets.set("f1", frame("f1"));
    expect(deckPaintOrDefault(board).paper).toBe("#26241f");
  });
});
