import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import {
  DECK_THUMB_HEIGHT,
  DECK_THUMB_WIDTH,
  deckThumbFit,
  deckThumbSignatures,
  deckThumbSize,
} from "./deckThumbGeometry";

function widget(
  id: string,
  type: Widget["type"],
  overrides: Partial<Widget> = {},
): Widget {
  return {
    id,
    type,
    parentId: null,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    ...overrides,
  };
}

describe("sorter thumbnail geometry (ADR-337, BUILD-BRIEF §7)", () => {
  it("is 128 × 72 at 16:9 and 96 × 72 at 4:3, the deck's own aspect", () => {
    expect(deckThumbSize("16:9")).toEqual({ width: 128, height: 72 });
    expect(deckThumbSize("4:3")).toEqual({ width: 96, height: 72 });
    expect(DECK_THUMB_WIDTH["16:9"] / DECK_THUMB_HEIGHT).toBeCloseTo(16 / 9, 5);
    expect(DECK_THUMB_WIDTH["4:3"] / DECK_THUMB_HEIGHT).toBeCloseTo(4 / 3, 5);
  });

  it("contains a 4:3 slide in the 16:9 thumb, centred with paper at both sides", () => {
    expect(deckThumbFit({ width: 1440, height: 1080 }, "16:9")).toEqual({
      x: 16,
      y: 0,
      width: 96,
      height: 72,
    });
  });

  it("contains a 16:9 slide in the 4:3 thumb, centred with paper above and below", () => {
    expect(deckThumbFit({ width: 1920, height: 1080 }, "4:3")).toEqual({
      x: 0,
      y: 9,
      width: 96,
      height: 54,
    });
  });

  it("fills the thumb when the picture already has the deck's aspect", () => {
    expect(deckThumbFit({ width: 1920, height: 1080 }, "16:9")).toEqual({
      x: 0,
      y: 0,
      width: 128,
      height: 72,
    });
  });
});

describe("sorter thumbnail signatures (ADR-337, BUILD-BRIEF §7)", () => {
  const slide = widget("slide-a", "frame", { width: 1920, height: 1080 });
  const other = widget("slide-b", "frame", { width: 1920, height: 1080 });

  it("repaints a slide when its own text changes and leaves the other card alone", () => {
    const before = deckThumbSignatures(
      [slide, other],
      ["slide-a", "slide-b"],
      "16:9",
      "paper",
      {},
    );
    const after = deckThumbSignatures(
      [slide, { ...other, title: "Edited" }],
      ["slide-a", "slide-b"],
      "16:9",
      "paper",
      {},
    );
    expect(after.get("slide-a")).toBe(before.get("slide-a"));
    expect(after.get("slide-b")).not.toBe(before.get("slide-b"));
  });

  it("repaints a frame when a child changes, because the picture is the subtree", () => {
    const child = widget("child", "sticky_note", {
      parentId: "slide-a",
      content: "Before",
    });
    const before = deckThumbSignatures(
      [slide, child],
      ["slide-a"],
      "16:9",
      "paper",
      {},
    );
    const after = deckThumbSignatures(
      [slide, { ...child, content: "After" }],
      ["slide-a"],
      "16:9",
      "paper",
      {},
    );
    expect(after.get("slide-a")).not.toBe(before.get("slide-a"));
  });

  it("repaints on a theme or format change, and when a kanban card moves", () => {
    const base = deckThumbSignatures([slide], ["slide-a"], "16:9", "paper", {});
    const theme = deckThumbSignatures([slide], ["slide-a"], "16:9", "midnight", {});
    const format = deckThumbSignatures([slide], ["slide-a"], "4:3", "paper", {});
    const kanban = deckThumbSignatures([slide], ["slide-a"], "16:9", "paper", {
      kanban: {
        columns: [{ id: "c1", title: "Todo", accent: "#000000", width: 300 }],
        swimlanes: [{ id: "l1", title: "Lane" }],
        cards: {},
        newColumnWidth: 300,
        headerHeight: 48,
      },
    });
    expect(theme.get("slide-a")).not.toBe(base.get("slide-a"));
    expect(format.get("slide-a")).not.toBe(base.get("slide-a"));
    expect(kanban.get("slide-a")).not.toBe(base.get("slide-a"));
  });

  it("gives a two-sided note a new picture when its materialised side changes", () => {
    const note = widget("note", "sticky_note", {
      side: "front",
      backContent: "Answer",
    });
    const front = deckThumbSignatures([note], ["note"], "16:9", "paper", {});
    const back = deckThumbSignatures(
      [{ ...note, side: "back" }],
      ["note"],
      "16:9",
      "paper",
      {},
    );
    expect(back.get("note")).not.toBe(front.get("note"));
  });
});
