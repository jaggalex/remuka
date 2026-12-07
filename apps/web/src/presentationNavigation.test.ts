import { describe, expect, it } from "vitest";
import { movedStepIndex } from "./presentationNavigation";

describe("deck show navigation (ADR-337 §12.3)", () => {
  it("stops at the last step instead of wrapping", () => {
    expect(movedStepIndex(0, 1, 3, false)).toBe(1);
    expect(movedStepIndex(1, 1, 3, false)).toBe(2);
    expect(movedStepIndex(2, 1, 3, false)).toBeNull();
  });

  it("does not wrap backwards on the first step", () => {
    expect(movedStepIndex(2, -1, 3, false)).toBe(1);
    expect(movedStepIndex(0, -1, 3, false)).toBeNull();
  });

  it("keeps the quiz wraparound", () => {
    expect(movedStepIndex(2, 1, 3, true)).toBe(0);
    expect(movedStepIndex(0, -1, 3, true)).toBe(2);
  });

  it("ignores an empty or stale index", () => {
    expect(movedStepIndex(0, 1, 0, false)).toBeNull();
    expect(movedStepIndex(4, 1, 3, false)).toBeNull();
  });
});
