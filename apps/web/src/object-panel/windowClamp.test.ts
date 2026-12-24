import { describe, expect, it } from "vitest";
import { headerMenuBounds, placeWindow, type WindowBounds, type WindowRect } from "./windowClamp";

/**
 * Every window of a bar lands in the same strip (ADR-129).
 *
 * The strip starts past the rail and stops before the inspector; a window that does not
 * fit is shifted, never cut, and one taller than the strip scrolls. These are the numbers
 * the hook applies, without a browser.
 */
const bounds: WindowBounds = { left: 60, top: 60, right: 1000, bottom: 700 };
const rect = (left: number, top: number, width = 300, height = 400): WindowRect => ({
  left,
  top,
  width,
  height,
});

describe("the panel window clamp", () => {
  it("leaves a window that already fits alone", () => {
    expect(placeWindow(rect(400, 200), bounds)).toEqual({ dx: 0, dy: 0, maxHeight: null });
  });

  it("pushes a window off the rail", () => {
    // The bar sits at the very edge of the canvas; the window would start under the rail.
    expect(placeWindow(rect(10, 200), bounds).dx).toBe(50);
  });

  it("pulls a window back from the inspector", () => {
    // The strip ends at 1000, so a 300 px window may start at most at 700.
    expect(placeWindow(rect(900, 200), bounds).dx).toBe(-200);
  });

  it("moves a window up when the bar is near the bottom", () => {
    // height 400, bottom 700: the top may be at most 300.
    expect(placeWindow(rect(400, 500), bounds).dy).toBe(-200);
  });

  it("never shifts a window past the top edge", () => {
    // 600 px tall in a 640 px strip: it is pinned to the top and scrolls.
    const tall = placeWindow(rect(400, 100, 300, 1000), bounds);
    expect(tall.dy).toBe(-40);
    expect(tall.maxHeight).toBe(640);
  });

  it("keeps a window wider than the strip at its width, inside the right edge", () => {
    const narrow: WindowBounds = { left: 900, top: 60, right: 1000, bottom: 700 };
    // The 300 px window cannot fit between the rail and the inspector. ADR-129 pinned it
    // to the strip's left edge and let it run off the right; ADR-359 covers the rail.
    expect(placeWindow(rect(950, 200), narrow).dx).toBe(-250);
  });

  it("moves a window wider than the strip over the rail, not off the screen (UX-140)", () => {
    // 390 px phone: the strip is 60…382 and the colour window is 354 px wide.
    const phone: WindowBounds = { left: 60, top: 60, right: 382, bottom: 836 };
    expect(placeWindow(rect(72, 118, 354), phone).dx).toBe(28 - 72);
    // 360 px: exactly the window between two edges.
    expect(placeWindow(rect(72, 118, 344), { ...phone, right: 352 }).dx).toBe(8 - 72);
  });

  it("starts at the screen's edge when even the screen is narrower", () => {
    const narrow: WindowBounds = { left: 60, top: 60, right: 200, bottom: 700 };
    expect(placeWindow(rect(72, 200), narrow).dx).toBe(8 - 72);
  });
});

describe("a header menu (UX-135, UX-154)", () => {
  it("comes back from the left edge", () => {
    const menu = rect(-22, 56, 288, 300);
    expect(placeWindow(menu, headerMenuBounds({ width: 360, height: 640 }, menu)))
      .toEqual({ dx: 30, dy: 0, maxHeight: null });
  });

  it("scrolls below its trigger instead of covering the header", () => {
    const menu = rect(496, 56, 340, 510);
    expect(placeWindow(menu, headerMenuBounds({ width: 844, height: 390 }, menu)))
      .toEqual({ dx: 0, dy: 0, maxHeight: 326 });
  });
});
