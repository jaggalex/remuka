import { describe, expect, it } from "vitest";
import { BoardDocument } from "@remo/doc";
import { DECK_THEME_BY_ID } from "@remo/deck";
import type { Widget } from "@remo/model";
import {
  addableSelection,
  deckFormatOf,
  deckLayoutOf,
  deckThemeName,
  deckThemeOf,
  isSlideOffFormat,
  slideDisplayName,
} from "./deckState";

function frame(overrides: Partial<Widget> = {}): Widget {
  return {
    id: "f",
    type: "frame",
    parentId: null,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    ...overrides,
  };
}

function sticky(id = "s"): Widget {
  return {
    id,
    type: "sticky_note",
    parentId: null,
    x: 0,
    y: 0,
    width: 160,
    height: 180,
  };
}

describe("deck meta (ADR-337)", () => {
  it("reads the default format and theme when the room has neither", () => {
    const board = new BoardDocument();
    expect(deckFormatOf(board)).toBe("16:9");
    expect(deckThemeOf(board)).toBe("paper");
  });

  it("reads both values and ignores an unknown one", () => {
    const board = new BoardDocument();
    board.meta.set("deck_format", "4:3");
    board.meta.set("deck_theme", "graphite");
    expect(deckFormatOf(board)).toBe("4:3");
    expect(deckThemeOf(board)).toBe("graphite");

    board.meta.set("deck_format", "11:9");
    board.meta.set("deck_theme", "no-such-theme");
    expect(deckFormatOf(board)).toBe("16:9");
    expect(deckThemeOf(board)).toBe("paper");
  });

  it("names a theme in both interface languages", () => {
    const graphite = DECK_THEME_BY_ID.graphite;
    expect(deckThemeName(graphite, "ru")).toBe("Графит");
    expect(deckThemeName(graphite, "en")).toBe("Graphite");
  });
});

describe("not by format", () => {
  it("flags a frame that is not the deck size, in either direction", () => {
    expect(isSlideOffFormat(frame(), "16:9")).toBe(false);
    expect(isSlideOffFormat(frame({ width: 1440 }), "16:9")).toBe(true);
    expect(isSlideOffFormat(frame({ height: 900 }), "16:9")).toBe(true);
    expect(isSlideOffFormat(frame({ width: 1440 }), "4:3")).toBe(false);
  });

  it("does not flag a non-frame slide: the stage fits it", () => {
    expect(isSlideOffFormat(sticky(), "16:9")).toBe(false);
  });
});

describe("slide layout identity", () => {
  it("recognises a created frame by its layout name in either language", () => {
    expect(deckLayoutOf(frame({ name: "Титул" }))?.id).toBe("title");
    expect(deckLayoutOf(frame({ name: "Title" }))?.id).toBe("title");
    expect(deckLayoutOf(frame({ name: "Team offsite" }))).toBeNull();
    expect(deckLayoutOf(sticky())).toBeNull();
  });
});

describe("selection", () => {
  it("keeps only widgets that can join the deck and are not slides yet", () => {
    const widgets = [frame(), sticky("note")];
    const byId = new Map(widgets.map((widget) => [widget.id, widget]));
    expect(addableSelection(["f", "note", "missing"], new Set(["f"]), byId)).toEqual(["note"]);
  });
});

describe("slideDisplayName (ADR-337)", () => {
  it("uses the content title when the frame only carries the layout name", () => {
    const frame = { id: "f", type: "frame" as const, name: "Титул", x: 0, y: 0, width: 1920, height: 1080, parentId: null };
    const title = { id: "t", type: "text" as const, name: "title", parentId: "f", x: 0, y: 0, width: 100, height: 40, content: "Запуск онбординга" };
    expect(slideDisplayName(frame, [frame, title], "ru")).toBe("Запуск онбординга");
  });
});
