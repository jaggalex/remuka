/**
 * The inline editor's defaults, checked against the values a document holds.
 *
 * Regression for a review finding: when paint defaults moved into objectDefaults.ts, the
 * card branch kept the *name* as a string — `"DEFAULT_FILL"` — which is not a CSS colour.
 * Cards therefore opened over a transparent editor instead of the white sheet they paint.
 */
import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { editorTargetFor } from "./editorTarget";
import { DEFAULT_FILL } from "./objectDefaults";
import { DEFAULT_SETTINGS } from "./settings";

const RECT = { width: 1000, height: 800 } as DOMRect;
const CAMERA = { x: 0, y: 0, zoom: 1 };

function targetFor(widget: Widget, settings = DEFAULT_SETTINGS) {
  return editorTargetFor({
    editingId: widget.id,
    widgets: [widget],
    layouts: new Map(),
    camera: CAMERA,
    settings,
    deltaOf: () => [],
    widgetById: () => widget,
    rect: RECT,
  });
}

function widget(type: Widget["type"], style?: Widget["style"]): Widget {
  return {
    id: `w-${type}`,
    type,
    parentId: null,
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    style,
  };
}

describe("card editor defaults", () => {
  it("opens a card on the same white fill it is painted with", () => {
    const target = targetFor(widget("card"));
    expect(target?.fill).toBe(DEFAULT_FILL);
    expect(target?.fill).toBe("#ffffff");
  });

  it("does not leak the constant's name as a colour", () => {
    expect(targetFor(widget("card"))?.fill).not.toBe("DEFAULT_FILL");
  });

  it("keeps the other branches unchanged", () => {
    expect(targetFor(widget("shape"))?.fill).toBe(DEFAULT_FILL);
    expect(targetFor(widget("shape", { fillColor: "#ffcc00" }))?.fill).toBe("#ffcc00");
    expect(targetFor(widget("text"))?.fill).toBe("transparent");
  });

  it("opens block formats only where the kind allows them (ADR-252 §2.5)", () => {
    expect(targetFor(widget("sticky_note"))?.richBlocks).toBe(true);
    expect(targetFor(widget("shape"))?.richBlocks).toBe(true);
    expect(targetFor(widget("text"))?.richBlocks).toBe(true);
    // A card is a title: inline marks only, so the line tools are not offered there.
    expect(targetFor(widget("card"))?.richBlocks).toBe(false);
  });
});

describe("the editor's type is the painter's (ADR-038)", () => {
  it.each(["text", "sticky_note", "shape"] as const)("%s is regular at every size", (type) => {
    for (const fontSize of [undefined, 16, 24, 25, 30, 96]) {
      expect(targetFor(widget(type, fontSize ? { fontSize } : undefined))?.fontWeight).toBe(400);
    }
  });

  it("a card is semibold, as its title is painted", () => {
    expect(targetFor(widget("card"))?.fontWeight).toBe(600);
  });

  it("takes the typeface from canvas settings", () => {
    const family = 'Georgia, "DejaVu Serif", serif';
    const target = targetFor(widget("text"), { ...DEFAULT_SETTINGS, text: { fontFamily: family } });
    expect(target?.fontFamily).toBe(family);
  });
});
