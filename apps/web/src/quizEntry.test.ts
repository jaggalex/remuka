import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { quizEntry } from "./quizEntry";

const frame = (id: string, x: number, y: number) =>
  ({ id, type: "frame", parentId: null, x, y, width: 100, height: 100, title: id }) as Widget;
const card = (id: string, parentId: string | null, backContent?: string) =>
  ({ id, type: "sticky_note", parentId, x: 0, y: 0, width: 10, height: 10, backContent }) as Widget;

describe("the section a quiz runs over (ADR-375, UX-031)", () => {
  const room = [frame("low", 0, 500), frame("right", 300, 0), frame("left", 0, 0), frame("empty", -500, -500),
    card("a", "low", "A"), card("b", "right", "B"), card("c", "left", "C"), card("d", "empty")];

  it("needs a two-sided note inside a section", () => {
    expect(quizEntry([frame("f", 0, 0), card("a", "f"), card("b", null, "B"), card("c", "f", "  ")], [])).toBeNull();
  });
  it("takes the selected section, the section of the selection, or the first one", () => {
    expect(quizEntry(room, [])?.frameId).toBe("left");
    expect(quizEntry(room, ["low"])?.frameId).toBe("low");
    expect(quizEntry(room, ["b"])?.frameId).toBe("right");
    expect(quizEntry(room, ["empty"])?.frameId).toBe("left");
  });
});
