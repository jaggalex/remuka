import { describe, expect, it } from "vitest";
import { stickyFoldSize } from "./stickyPaint";

describe("two-sided sticker fold (ADR-320)", () => {
  it("is 13 % of the smaller side at 100 %", () => {
    expect(stickyFoldSize(180, 140, 1)).toBeCloseTo(18.2, 5);
  });

  it("never falls below 10 screen pixels", () => {
    // 90 × 70 on screen at 50 %: 9.1 object units would be 4.55 screen pixels.
    expect(stickyFoldSize(180, 140, 0.5)).toBeCloseTo(20, 5);
  });

  it("never grows above 48 screen pixels", () => {
    expect(stickyFoldSize(180, 140, 4)).toBeCloseTo(12, 5);
  });
});
