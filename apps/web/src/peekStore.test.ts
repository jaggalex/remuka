import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { clearPeek, currentPeek, peekSideOf, togglePeek } from "./peekStore";

const note = (id: string, side: "front" | "back", back = "Answer"): Widget =>
  ({
    id,
    type: "sticky_note",
    x: 0,
    y: 0,
    width: 160,
    height: 180,
    parentId: "f1",
    side,
    content: "Question",
    backContent: back,
  }) as Widget;

describe("the personal peek (ADR-325)", () => {
  it("needs exactly one two-sided sticker", () => {
    expect(togglePeek([note("a", "front")], [])).toBe(false);
    expect(togglePeek([note("a", "front")], ["a", "b"])).toBe(false);
    expect(togglePeek([note("a", "front", "")], ["a"])).toBe(false);
    expect(currentPeek()).toBeNull();
  });

  it("shows the other side and closes on the same key", () => {
    expect(togglePeek([note("a", "front")], ["a"])).toBe(true);
    expect(currentPeek()).toEqual({ id: "a", side: "back", confirmed: "front" });
    expect(peekSideOf("a")).toBe("back");
    expect(peekSideOf("b")).toBeNull();
    expect(togglePeek([note("a", "front")], ["a"])).toBe(true);
    expect(currentPeek()).toBeNull();
  });

  it("peeks at the question when the room already shows the answer", () => {
    expect(togglePeek([note("a", "back")], ["a"])).toBe(true);
    expect(currentPeek()).toEqual({ id: "a", side: "front", confirmed: "back" });
    clearPeek();
    expect(currentPeek()).toBeNull();
  });

  it("closes without touching the selection", () => {
    togglePeek([note("a", "front")], ["a"]);
    clearPeek();
    expect(currentPeek()).toBeNull();
  });
});
