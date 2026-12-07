import { describe, expect, it } from "vitest";
import {
  aspectBox,
  containRect,
  stageAudienceCursor,
  stageBarLayout,
  stageGeometry,
  stageRect,
  stageScreenToWorld,
  stageWorldToScreen,
  tableCropBox,
  unionRects,
} from "./stageGeometry";

/**
 * The stage's measured geometry (ADR-337, BUILD-BRIEF §12.1).
 *
 * The acceptance frames are 1920, 1440, 1024 and 390; these tests pin the exact
 * rectangles so a later layout change cannot silently move the slide off the brief.
 */
describe("stage geometry (BUILD-BRIEF §12.1)", () => {
  it("reproduces the 1920 full-HD row", () => {
    const wide = stageGeometry({ width: 1920, height: 1080 }, "16:9");
    expect(stageRect(wide)).toEqual({ x: 160, y: 64, width: 1600, height: 900 });
    expect(wide.bar).toEqual({ height: 48, bottom: 32, maxWidth: 560 });
    expect(wide.radius).toBe(12);
    expect(wide.iconOnly).toBe(false);

    const full = stageGeometry({ width: 1920, height: 1080 }, "4:3");
    expect(stageRect(full)).toEqual({ x: 360, y: 64, width: 1200, height: 900 });
  });

  it("reproduces the 1440 row", () => {
    const wide = stageGeometry({ width: 1440, height: 900 }, "16:9");
    expect(stageRect(wide)).toEqual({ x: 80, y: 70, width: 1280, height: 720 });
    expect(wide.bar).toEqual({ height: 48, bottom: 24, maxWidth: 560 });
    expect(stageGeometry({ width: 1440, height: 900 }, "4:3")).toMatchObject({
      left: 240,
      top: 70,
      width: 960,
      height: 720,
    });
  });

  it("reproduces the 1024 row", () => {
    const wide = stageGeometry({ width: 1024, height: 768 }, "16:9");
    expect(stageRect(wide)).toEqual({ x: 64, y: 112, width: 896, height: 504 });
    expect(wide.bar).toEqual({ height: 44, bottom: 16, maxWidth: 480 });
    expect(stageGeometry({ width: 1024, height: 768 }, "4:3")).toMatchObject({
      left: 176,
      top: 112,
      width: 672,
      height: 504,
    });
  });

  it("reproduces the 390 row and drops notes and the step line", () => {
    const phone = stageGeometry({ width: 390, height: 844 }, "16:9");
    expect(stageRect(phone)).toEqual({ x: 16, y: 297, width: 358, height: 201 });
    expect(phone.bar).toEqual({ height: 40, bottom: 12, maxWidth: 358 });
    expect(phone.radius).toBe(6);
    expect(phone.iconOnly).toBe(true);
    expect(phone.showNotes).toBe(false);
    expect(phone.showStep).toBe(false);
    expect(phone.exitSize).toBe(32);
    expect(stageGeometry({ width: 390, height: 844 }, "4:3")).toMatchObject({
      left: 61,
      top: 297,
      width: 268,
      height: 201,
    });
  });

  it("models the presenter bar: compact controls on desktop/tablet, touch on the phone", () => {
    expect(stageBarLayout(stageGeometry({ width: 1440, height: 900 }, "16:9"))).toEqual({
      control: 28,
      counter: 44,
      dividers: true,
    });
    expect(stageBarLayout(stageGeometry({ width: 1024, height: 768 }, "16:9"))).toEqual({
      control: 28,
      counter: 44,
      dividers: true,
    });
    const phone = stageBarLayout(stageGeometry({ width: 390, height: 844 }, "16:9"));
    expect(phone).toEqual({ control: 32, counter: 0, dividers: false });
    // Figma's phone bar: 2 × 8 padding + 4 × 28 controls + 2 dividers + 6 × 2 gaps
    // + 44 counter + 2 × 1 border = 188.
    expect(2 * 8 + 4 * 28 + 2 + 6 * 2 + 44 + 2).toBe(188);
    // The app keeps 32 px targets, drops the counter well/dividers and trims the gap to
    // 2 px (deck-stage.css): 2 × 8 + 4 × 32 + 4 × 2 = 152, + 28 px digits + 2 border.
    const fixed = 2 * 8 + 4 * phone.control + 4 * 2;
    expect(fixed).toBe(152);
    expect(fixed + 28 + 2).toBe(182);
  });

  it("shrinks a card instead of overflowing an unusual viewport", () => {
    const short = stageGeometry({ width: 1024, height: 520 }, "16:9");
    expect(short.top).toBeGreaterThanOrEqual(40);
    expect(short.top + short.height).toBeLessThanOrEqual(520 - 80);
    expect(short.width).toBeLessThan(896);
  });
});

describe("stage fitting helpers", () => {
  it("letterboxes an off-format frame inside the card", () => {
    expect(containRect({ width: 800, height: 600 }, { x: 0, y: 0, width: 1600, height: 900 })).toEqual({
      x: 200,
      y: 0,
      width: 1200,
      height: 900,
    });
  });

  it("keeps an on-format frame exactly on the card", () => {
    const area = { x: 80, y: 70, width: 1280, height: 720 };
    expect(containRect({ width: 1920, height: 1080 }, area)).toEqual(area);
  });

  it("gives a floating object the deck aspect and equal paper margins", () => {
    const object = { x: 100, y: 200, width: 400, height: 300 };
    const box = aspectBox(object, 16 / 9, 24);
    expect(box.width / box.height).toBeCloseTo(16 / 9, 5);
    expect(box.x).toBeLessThan(object.x);
    expect(box.y).toBeLessThan(object.y);
    expect(box.x + box.width).toBeGreaterThan(object.x + object.width);
    expect(box.y + box.height).toBeGreaterThan(object.y + object.height);
    expect(box.x + box.width / 2).toBeCloseTo(object.x + object.width / 2, 5);
    expect(box.y + box.height / 2).toBeCloseTo(object.y + object.height / 2, 5);
  });

  it("shows a table cell with its row and column headers in the slide aspect", () => {
    const cell = { x: 200, y: 300, width: 240, height: 120 };
    const column = { x: 200, y: 240, width: 240, height: 48 };
    const row = { x: 120, y: 300, width: 72, height: 120 };
    const crop = tableCropBox(cell, column, row, 16 / 9, 60);
    expect(crop.width / crop.height).toBeCloseTo(16 / 9, 5);
    // Every part of the focus — and its padding — survives the crop.
    for (const rect of [cell, column, row]) {
      expect(crop.x).toBeLessThanOrEqual(rect.x - 60 + 0.001);
      expect(crop.y).toBeLessThanOrEqual(rect.y - 60 + 0.001);
      expect(crop.x + crop.width).toBeGreaterThanOrEqual(rect.x + rect.width + 60 - 0.001);
      expect(crop.y + crop.height).toBeGreaterThanOrEqual(rect.y + rect.height + 60 - 0.001);
    }
  });

  it("returns null for an empty union", () => {
    expect(unionRects([null, undefined])).toBeNull();
  });
});

/**
 * The presenter's pointer (ADR-337 §12): awareness carries a world point, every screen
 * maps it through its own card. These tests pin the whole-slide fit, the table crop and
 * the two "off the slide" answers.
 */
describe("stage cursor mapping", () => {
  const dest = { x: 80, y: 70, width: 1280, height: 720 };

  it("maps a whole slide corner to corner", () => {
    const frame = { box: { x: 100, y: 200, width: 1600, height: 900 }, dest };
    expect(stageWorldToScreen({ x: 100, y: 200 }, frame)).toEqual({ x: 80, y: 70 });
    expect(stageWorldToScreen({ x: 900, y: 650 }, frame)).toEqual({ x: 720, y: 430 });
    expect(stageScreenToWorld({ x: 720, y: 430 }, frame)).toEqual({ x: 900, y: 650 });
    expect(stageScreenToWorld({ x: 1360, y: 790 }, frame)).toEqual({ x: 1700, y: 1100 });
  });

  it("returns null off the card, so the pointer is not published there", () => {
    const frame = { box: { x: 100, y: 200, width: 1600, height: 900 }, dest };
    expect(stageScreenToWorld({ x: 79, y: 70 }, frame)).toBeNull();
    expect(stageScreenToWorld({ x: 720, y: 791 }, frame)).toBeNull();
    expect(stageWorldToScreen({ x: 99, y: 200 }, frame)).toBeNull();
    expect(stageWorldToScreen({ x: 900, y: 1101 }, frame)).toBeNull();
  });

  it("maps the table crop, not the whole table", () => {
    const cell = { x: 200, y: 300, width: 240, height: 120 };
    const column = { x: 200, y: 240, width: 240, height: 48 };
    const row = { x: 120, y: 300, width: 72, height: 120 };
    const frame = { box: tableCropBox(cell, column, row, 16 / 9, 60), dest };
    const center = { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 };

    const screen = stageWorldToScreen(center, frame);
    expect(screen).not.toBeNull();
    expect(screen!.x).toBeGreaterThan(dest.x);
    expect(screen!.x).toBeLessThan(dest.x + dest.width);
    expect(screen!.y).toBeGreaterThan(dest.y);
    expect(screen!.y).toBeLessThan(dest.y + dest.height);

    const back = stageScreenToWorld(screen!, frame);
    expect(back!.x).toBeCloseTo(center.x, 5);
    expect(back!.y).toBeCloseTo(center.y, 5);

    // The crop is the slide: a point above the header row is off the card.
    expect(stageWorldToScreen({ x: center.x, y: frame.box.y - 1 }, frame)).toBeNull();
    expect(stageScreenToWorld({ x: dest.x - 1, y: dest.y + 10 }, frame)).toBeNull();
  });

  it("shows the peer cursor to the audience only, and never off the slide", () => {
    const frame = { box: { x: 100, y: 200, width: 1600, height: 900 }, dest };
    expect(stageAudienceCursor("audience", { x: 900, y: 650 }, frame)).toEqual({
      x: 720,
      y: 430,
    });
    expect(stageAudienceCursor("presenter", { x: 900, y: 650 }, frame)).toBeNull();
    expect(stageAudienceCursor("audience", null, frame)).toBeNull();
    expect(stageAudienceCursor("audience", { x: 0, y: 0 }, frame)).toBeNull();
  });
});
