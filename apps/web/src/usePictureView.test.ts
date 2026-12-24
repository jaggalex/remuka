import { describe, expect, it } from "vitest";
import { pictureStep } from "./usePictureView";

describe("the picture under two fingers (ADR-360)", () => {
  it("keeps the point between the fingers while they spread and move", () => {
    const view = { scale: 0.5, x: 10, y: -20 };
    const next = pictureStep(view, 2, { x: 60, y: 30 }, { x: 70, y: 25 });
    expect(next.scale).toBe(1);
    // The picture's own point under the fingers is the same before and after.
    expect((70 - next.x) / next.scale).toBeCloseTo((60 - view.x) / view.scale);
    expect((25 - next.y) / next.scale).toBeCloseTo((30 - view.y) / view.scale);
  });

  it("slides nothing at the limit, however far the fingers spread", () => {
    const view = { scale: 8, x: 40, y: 0 };
    expect(pictureStep(view, 3, { x: 100, y: 100 })).toEqual(view);
  });
});
