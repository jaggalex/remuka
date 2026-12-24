import { describe, expect, it } from "vitest";
import { MAX_ZOOM, screenToWorld, type Camera } from "@remo/canvas";
import { cameraStep, panBy, spanFactor, touchSpan } from "./touchPoints";

const rect = { left: 50, top: 20, width: 800, height: 600 } as DOMRect;
const view = { x: 0, y: 0, width: 800, height: 600 };
const under = (camera: Camera, point: { x: number; y: number }) =>
  screenToWorld(camera, view, { x: point.x - rect.left, y: point.y - rect.top });

describe("touch points", () => {
  it("reads the middle and the span of the first two fingers", () => {
    expect(touchSpan([])).toBeNull();
    expect(touchSpan([{ x: 3, y: 4 }])).toEqual({ x: 3, y: 4, span: 0 });
    expect(touchSpan([{ x: 0, y: 0 }, { x: 6, y: 8 }, { x: 900, y: 900 }])).toEqual({ x: 3, y: 4, span: 10 });
  });

  it("scales only between two pairs of fingers", () => {
    const one = { x: 0, y: 0, span: 0 };
    const two = { x: 0, y: 0, span: 50 };
    expect(spanFactor(two, { ...two, span: 100 })).toBe(2);
    expect(spanFactor(one, two)).toBe(1);
    expect(spanFactor(two, one)).toBe(1);
  });

  it("keeps the board under the fingers while they move and spread at once", () => {
    const camera = { x: 120, y: -40, zoom: 0.5 };
    const before = { x: 300, y: 200, span: 80 };
    const after = { x: 360, y: 170, span: 200 };
    const next = cameraStep(camera, rect, before, after);
    expect(next.zoom).toBeCloseTo(1.25);
    expect(under(next, after).x).toBeCloseTo(under(camera, before).x);
    expect(under(next, after).y).toBeCloseTo(under(camera, before).y);
  });

  it("stops at the largest zoom and still slides", () => {
    const next = cameraStep({ x: 0, y: 0, zoom: MAX_ZOOM }, rect, { x: 450, y: 320, span: 50 }, { x: 458, y: 320, span: 500 });
    expect(next).toEqual({ x: -1, y: 0, zoom: MAX_ZOOM });
  });

  it("pans by screen pixels at any zoom", () => {
    expect(panBy({ x: 10, y: 10, zoom: 2 }, 20, -10)).toEqual({ x: 0, y: 15, zoom: 2 });
  });
});
