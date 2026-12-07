import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { deckSlideSelection } from "./deckInspector";

function widget(id: string, type: Widget["type"] = "frame"): Widget {
  return { id, type, parentId: null, x: 0, y: 0, width: 1920, height: 1080 };
}

describe("deckSlideSelection (ADR-337 §10)", () => {
  it("takes a single selected object that is in the deck", () => {
    const widgets = [widget("a"), widget("b")];
    expect(deckSlideSelection(widgets, ["b"], ["a", "b", "c"])).toEqual({
      widget: widgets[1],
      index: 1,
      total: 3,
    });
  });

  it("keeps the generic inspector for a multi-selection", () => {
    const widgets = [widget("a"), widget("b")];
    expect(deckSlideSelection(widgets, ["a", "b"], ["a", "b"])).toBeNull();
  });

  it("keeps the object inspector for an object that is not a slide", () => {
    expect(deckSlideSelection([widget("a")], ["a"], ["b"])).toBeNull();
  });

  it("ignores an id that no longer exists in the document", () => {
    expect(deckSlideSelection([], ["a"], ["a"])).toBeNull();
  });

  it("uses the deck order, not the document order, for the position", () => {
    const widgets = [widget("a"), widget("b")];
    expect(deckSlideSelection(widgets, ["a"], ["b", "a"])?.index).toBe(1);
  });
});
