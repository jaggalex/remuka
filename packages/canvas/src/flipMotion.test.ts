import { describe, expect, it } from "vitest";
import { FLIP, closeAgeForScale, flipAt, openAgeForScale } from "./flipMotion";

describe("the 220 ms turn (ADR-320 §4, design Д2)", () => {
  it("uses the design's numbers", () => {
    expect(FLIP).toMatchObject({ closeMs: 100, openMs: 120, totalMs: 220, edgeScale: 0.06 });
  });

  it("starts flat on the old side and ends flat on the new one", () => {
    expect(flipAt(0, "front", "back")).toMatchObject({ side: "front", scale: 1, textAlpha: 1 });
    expect(flipAt(FLIP.totalMs, "front", "back")).toMatchObject({
      side: "back",
      scale: 1,
      textAlpha: 1,
    });
    // The same turn in the other direction swaps at the same instant.
    expect(flipAt(FLIP.closeMs, "back", "front")).toMatchObject({
      side: "front",
      scale: FLIP.edgeScale,
      textAlpha: 0,
    });
  });

  it("swaps the side only at the narrow phase", () => {
    expect(flipAt(99, "front", "back").side).toBe("front");
    expect(flipAt(100, "front", "back").side).toBe("back");
    expect(flipAt(100, "front", "back").scale).toBeCloseTo(FLIP.edgeScale, 6);
  });

  it("narrows and widens without going past the edge", () => {
    const close = [0, 20, 40, 60, 80, 100].map((age) => flipAt(age, "front", "back").scale);
    expect(close).toEqual([...close].sort((a, b) => b - a));
    const open = [100, 120, 140, 160, 180, 200, 220].map(
      (age) => flipAt(age, "front", "back").scale,
    );
    expect(open).toEqual([...open].sort((a, b) => a - b));
    for (const age of [0, 25, 50, 75, 99, 100, 125, 150, 175, 200, 220]) {
      const { scale } = flipAt(age, "front", "back");
      expect(scale).toBeGreaterThanOrEqual(FLIP.edgeScale);
      expect(scale).toBeLessThanOrEqual(1);
    }
  });

  it("fades the old text out by 60 ms and the new one in from 160 ms", () => {
    expect(flipAt(0, "front", "back").textAlpha).toBe(1);
    expect(flipAt(30, "front", "back").textAlpha).toBeCloseTo(0.5, 6);
    expect(flipAt(60, "front", "back").textAlpha).toBe(0);
    expect(flipAt(100, "front", "back").textAlpha).toBe(0);
    expect(flipAt(159, "front", "back").textAlpha).toBe(0);
    expect(flipAt(160, "front", "back").textAlpha).toBe(0);
    expect(flipAt(190, "front", "back").textAlpha).toBeCloseTo(0.5, 6);
    expect(flipAt(220, "front", "back").textAlpha).toBe(1);
  });

  it("keeps the side when the command returns to it, and still turns the paper", () => {
    for (const age of [0, 50, 100, 150, 220]) {
      expect(flipAt(age, "back", "back").side).toBe("back");
    }
    expect(flipAt(100, "back", "back").scale).toBeCloseTo(FLIP.edgeScale, 6);
  });

  it("clamps an age outside the turn", () => {
    expect(flipAt(-50, "front", "back")).toEqual(flipAt(0, "front", "back"));
    expect(flipAt(500, "front", "back")).toEqual(flipAt(220, "front", "back"));
  });

  it("answers where the sheet already is when a turn is reversed", () => {
    for (const age of [0, 25, 50, 75, 100]) {
      const { scale } = flipAt(age, "front", "back");
      expect(closeAgeForScale(scale)).toBeCloseTo(age, 3);
    }
    for (const age of [100, 120, 140, 160, 180, 200, 220]) {
      const { scale } = flipAt(age, "front", "back");
      expect(openAgeForScale(scale)).toBeCloseTo(age, 3);
    }
    expect(closeAgeForScale(1)).toBe(0);
    expect(closeAgeForScale(FLIP.edgeScale)).toBeCloseTo(FLIP.closeMs, 6);
    expect(openAgeForScale(FLIP.edgeScale)).toBeCloseTo(FLIP.closeMs, 6);
    expect(openAgeForScale(1)).toBeCloseTo(FLIP.totalMs, 6);
  });
});
