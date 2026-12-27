import { describe, expect, it } from "vitest";
import { edgeLayout, HUD_EDGE, LAYER_GAP, type EdgeParts } from "./edgeLayout";
import { cameraShowing, freeSpot } from "./freeSpot";

/**
 * The edges of the canvas are one layout (ADR-366): whatever is open, on every size of the
 * acceptance profiles, no layer lies on another and the rail stays inside the canvas.
 */
const rail = { width: 60, height: 560 };
const SCREENS = [
  ["360×640", 360, 588, 300], ["390×844", 390, 792, 300], ["844×390", 844, 338, 330], ["667×375", 667, 323, 330],
  ["712×1138", 712, 1086, 330], ["820×1180", 820, 1128, 330], ["1180×820", 1180, 768, 330],
  ["390×844 with properties", 390, 396, 300], ["360×640 with properties", 360, 294, 300],
] as const;

function parts(width: number, height: number, hud: number, more: Partial<EdgeParts> = {}): EdgeParts {
  return {
    surface: { width, height },
    visible: { top: 0, bottom: height },
    rail,
    hud: { width: hud, height: 44 },
    sheet: null,
    plate: null,
    ...more,
  };
}

interface Rectangle { left: number; top: number; right: number; bottom: number }
const apart = (a: Rectangle, b: Rectangle) =>
  a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

function rectangles(input: EdgeParts): Record<string, Rectangle> {
  const { rail: r, hud, plate } = edgeLayout(input);
  const { width, height } = input.surface;
  const found: Record<string, Rectangle> = {
    rail: { left: 12, right: 72, top: r.top, bottom: r.top + Math.min(rail.height, r.maxHeight) },
    hud: { left: hud.left, right: hud.left + input.hud!.width, top: height - hud.bottom - 44, bottom: height - hud.bottom },
  };
  if (input.sheet) found.sheet = { left: input.sheet.left, right: input.sheet.right, top: height - input.sheet.height, bottom: height };
  if (input.plate) {
    const wide = Math.min(input.plate.width, width - HUD_EDGE - plate.left);
    found.plate = { left: plate.left, right: plate.left + wide, top: height - plate.bottom - input.plate.height, bottom: height - plate.bottom };
  }
  return found;
}

describe("the edges of the canvas", () => {
  for (const [name, width, height, hud] of SCREENS) {
    const sheetWidth = Math.min(560, width);
    const sheet = { left: (width - sheetWidth) / 2, right: (width + sheetWidth) / 2, top: height - 167, height: 167 };
    const plate = { width: 420, height: 34 };
    const cases: Record<string, Partial<EdgeParts>> = { "nothing open": {}, "a sheet": { sheet }, "a vote": { plate }, "both": { sheet, plate } };
    for (const [open, more] of Object.entries(cases)) {
      it(`keeps every layer apart at ${name} with ${open}`, () => {
        const found = Object.entries(rectangles(parts(width, height, hud, more)));
        for (const [first, a] of found) {
          expect(a.left, first).toBeGreaterThanOrEqual(0);
          expect(a.right, first).toBeLessThanOrEqual(width);
          expect(a.bottom, first).toBeLessThanOrEqual(height);
          for (const [second, b] of found) {
            if (first < second) expect(apart(a, b), `${first} and ${second}`).toBe(true);
          }
        }
      });
    }
  }

  it("centres a rail that fits and does not scroll it", () => {
    const { rail: place } = edgeLayout(parts(820, 1128, 330));
    expect(place).toMatchObject({ top: (1128 - 560) / 2, scrolls: false });
  });

  it.each(SCREENS)("counts a sheet as the bottom edge only while it stands there at %s", (_name, width, height, hud) => {
    const at = (top: number) => edgeLayout(parts(width, height, hud, {
      sheet: { left: 0, right: width, top, height: 167 }, plate: { width: 420, height: 34 },
    }));
    const without = edgeLayout(parts(width, height, hud, { plate: { width: 420, height: 34 } }));
    expect(at(8).hud, "at the top").toEqual(without.hud);
    expect(at(8).plate, "at the top").toEqual(without.plate);
    expect(at(height - 167).hud.bottom, "at the bottom").toBe(HUD_EDGE + 167);
    expect(at(height - 167.4).hud.bottom, "a part of a pixel off").toBe(HUD_EDGE + 167);
  });

  it.each(SCREENS)("keeps the rail and a new object from under a raised sheet at %s", (_name, width, height, hud) => {
    const wide = Math.min(560, width);
    const sheet = { left: (width - wide) / 2, right: (width + wide) / 2, top: 8, height: 167 };
    const { rail: place, free } = edgeLayout(parts(width, height, hud, { sheet }));
    expect(free.top).toBe(8 + 167 + LAYER_GAP);
    expect(free.bottom).toBe(edgeLayout(parts(width, height, hud)).free.bottom);
    // A low canvas has no room for a rail under it: there the rail keeps its height.
    if (sheet.left < 72 && height - 60 - LAYER_GAP - free.top >= 200) expect(place.top).toBeGreaterThanOrEqual(free.top);
    else expect(place).toEqual(edgeLayout(parts(width, height, hud)).rail);
  });

  it("scrolls the rail over the zoom panel on a low phone, and beside it on a lying one", () => {
    const low = edgeLayout(parts(360, 588, 300));
    expect(low.rail.scrolls).toBe(true);
    expect(low.hud.left).toBe(HUD_EDGE);
    const lying = edgeLayout(parts(844, 338, 330));
    expect(lying.hud.left).toBeGreaterThan(72);
    expect(lying.rail.maxHeight).toBe(338 - 24);
  });

  it("keeps the rail above an on-screen keyboard, and ignores one that leaves no room", () => {
    const typing = edgeLayout(parts(390, 792, 300, { visible: { top: 0, bottom: 456 } }));
    expect(typing.rail.top + Math.min(560, typing.rail.maxHeight)).toBeLessThanOrEqual(456 - LAYER_GAP);
    const lying = parts(844, 338, 330, { visible: { top: 0, bottom: 120 } });
    expect(edgeLayout(lying).rail).toEqual(edgeLayout(parts(844, 338, 330)).rail);
  });
});

describe("a place for a new object", () => {
  it.each(SCREENS)("is in the free part at %s", (_name, width, height, hud) => {
    const { free } = edgeLayout(parts(width, height, hud));
    const surface = { width, height };
    const camera = { x: 130, y: -70, zoom: 0.4 };
    for (let step = 0; step < 6; step += 1) {
      const at = freeSpot(free, surface, camera, { width: 260, height: 260 }, step);
      const x = width / 2 + (at.x - camera.x) * camera.zoom;
      const y = height / 2 + (at.y - camera.y) * camera.zoom;
      expect(x - 52).toBeGreaterThanOrEqual(free.left);
      expect(x + 52).toBeLessThanOrEqual(free.right);
      expect(y - 52).toBeGreaterThanOrEqual(free.top);
      expect(y + 52).toBeLessThanOrEqual(free.bottom);
    }
  });

  it("cascades, so two objects in a row are not one", () => {
    const { free } = edgeLayout(parts(390, 792, 300));
    const spots = [0, 1, 2].map((step) =>
      freeSpot(free, { width: 390, height: 792 }, { x: 0, y: 0, zoom: 0.4 }, { width: 161, height: 185 }, step));
    expect(new Set(spots.map((spot) => `${spot.x}:${spot.y}`)).size).toBe(3);
  });

  it("moves the view only when the object is not in the free part already", () => {
    const surface = { width: 390, height: 396 };
    const { free } = edgeLayout(parts(390, 396, 300));
    const camera = { x: 0, y: 0, zoom: 1 };
    expect(cameraShowing({ x: -60, y: -60, width: 100, height: 100 }, camera, surface, free)).toBeNull();
    const next = cameraShowing({ x: 0, y: 300, width: 100, height: 100 }, camera, surface, free)!;
    expect(next.zoom).toBe(1);
    expect(cameraShowing({ x: 0, y: 300, width: 100, height: 100 }, next, surface, free)).toBeNull();
  });
});
