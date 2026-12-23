import { describe, expect, it } from "vitest";
import { aimsAt, areaAt, placeMenu, placeSubmenu, SCREEN_EDGE, type ScreenArea } from "./placement";

/** A menu panel is 270 px wide; its rows are inset by the panel's padding. */
const WIDTH = 270;
const INSET = 9;
const GAP = 4;
const rowOf = (left: number, top = 300): ScreenArea => areaAt(left + INSET, top, WIDTH - INSET * 2, 36);
const size = (height: number) => ({ width: WIDTH, height });

/** How many pixels of an opener's row the panel covers. */
const covered = (row: ScreenArea, left: number) =>
  Math.max(0, Math.min(row.right, left + WIDTH) - Math.max(row.left, left));

describe("a chain of submenus (ADR-359, UX-058, UX-059)", () => {
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    it(`covers no level at any position of the root at ${viewport.width}`, () => {
      for (let root = SCREEN_EDGE; root <= viewport.width - SCREEN_EDGE - WIDTH; root += 1) {
        const first = rowOf(root);
        const second = placeSubmenu([first], size(400), viewport, GAP, 2);
        const third = placeSubmenu([first, rowOf(second.left)], size(600), viewport, GAP, 1);
        const where = `root at ${root}`;
        expect(covered(first, second.left), where).toBe(0);
        expect(covered(first, third.left), where).toBe(0);
        expect(covered(rowOf(second.left), third.left), where).toBe(0);
        for (const [panel, height] of [[second, 400], [third, 600]] as const) {
          expect(panel.left, where).toBeGreaterThanOrEqual(SCREEN_EDGE);
          expect(panel.left + WIDTH, where).toBeLessThanOrEqual(viewport.width - SCREEN_EDGE);
          expect(panel.top, where).toBeGreaterThanOrEqual(SCREEN_EDGE);
          expect(panel.top + height, where).toBeLessThanOrEqual(viewport.height - SCREEN_EDGE);
        }
      }
    });
  }

  it("opens to the right while the levels to come fit there, and to the left when they do not", () => {
    const viewport = { width: 1440, height: 900 };
    expect(placeSubmenu([rowOf(200)], size(300), viewport, GAP, 2).left).toBeGreaterThan(200);
    expect(placeSubmenu([rowOf(800)], size(300), viewport, GAP, 2).left).toBeLessThan(800);
    // One level fits on the right of the same row, so a last level stays there.
    expect(placeSubmenu([rowOf(800)], size(300), viewport, GAP, 1).left).toBeGreaterThan(800);
  });

  it("keeps the opener's own level clear when the window cannot hold three", () => {
    for (const [viewport, root] of [
      [{ width: 820, height: 1180 }, 275],
      [{ width: 1024, height: 768 }, 240],
    ] as const) {
      const first = rowOf(root);
      const second = placeSubmenu([first], size(400), viewport, GAP, 2);
      const third = placeSubmenu([first, rowOf(second.left)], size(600), viewport, GAP, 1);
      expect(covered(first, second.left)).toBe(0);
      expect(covered(rowOf(second.left), third.left)).toBe(0);
    }
  });
});

describe("the way to a submenu (UX-080)", () => {
  const panel: ScreenArea = { left: 260, top: 100, right: 530, bottom: 400 };
  const from = { x: 130, y: 118 };
  const along = (to: { x: number; y: number }, share: number) => ({
    x: from.x + (to.x - from.x) * share,
    y: from.y + (to.y - from.y) * share,
  });

  it("holds on a straight line to any corner of the panel", () => {
    for (const corner of [{ x: 260, y: 100 }, { x: 260, y: 400 }]) {
      for (const share of [0, 0.1, 0.5, 0.99]) expect(aimsAt(from, along(corner, share), panel)).toBe(true);
    }
  });

  it("does not hold down the list, back from the panel or past it", () => {
    expect(aimsAt(from, { x: 130, y: 160 }, panel)).toBe(false);
    expect(aimsAt(from, { x: 60, y: 130 }, panel)).toBe(false);
    expect(aimsAt(from, { x: 200, y: 480 }, panel)).toBe(false);
  });

  it("works the same for a panel on the left", () => {
    const left: ScreenArea = { left: 0, top: 100, right: 270, bottom: 400 };
    expect(aimsAt({ x: 400, y: 118 }, { x: 300, y: 250 }, left)).toBe(true);
    expect(aimsAt({ x: 400, y: 118 }, { x: 400, y: 160 }, left)).toBe(false);
  });
});

describe("a menu under its button", () => {
  const viewport = { width: 1366, height: 768 };
  const button = areaAt(1300, 700, 28, 28);

  it("opens up when the room below is short, and lines up with the button's end", () => {
    const at = placeMenu(button, { width: 220, height: 400 }, viewport, "vertical", 4, "end");
    expect(at).toEqual({ left: 1328 - 220, top: 700 - 4 - 400 });
  });

  it("keeps the starting edge by default", () => {
    expect(placeMenu(areaAt(100, 100, 28, 28), { width: 220, height: 400 }, viewport, "vertical", 4))
      .toEqual({ left: 100, top: 132 });
  });
});
