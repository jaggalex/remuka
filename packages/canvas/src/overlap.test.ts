import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { paintedOverlap } from "./overlap";

const box = (id: string, x: number, y: number, extra: Partial<Widget> = {}): Widget => ({
  id, type: "sticky_note", parentId: null, x, y, width: 100, height: 100, style: {}, ...extra,
});
const line = (id: string, from: string, to: string, extra: Partial<Widget> = {}) =>
  box(id, 0, 0, { type: "connector", connectorShape: "straight", start: { item: from }, end: { item: to }, ...extra });

const overlap = (widgets: Widget[], a: string, b: string) => {
  const find = (id: string) => widgets.find((widget) => widget.id === id)!;
  const test = paintedOverlap(widgets, new Map());
  expect(test(find(a), find(b))).toBe(test(find(b), find(a)));
  return test(find(a), find(b));
};

describe("paintedOverlap", () => {
  it("compares painted boxes: a shared edge and the corner of a turned one do not count", () => {
    const widgets = [box("a", 0, 0), box("edge", 100, 0), box("over", 90, 0), box("turned", 115, 60, { rotation: 45 })];
    expect(overlap(widgets, "a", "edge")).toBe(false);
    expect(overlap(widgets, "a", "over")).toBe(true);
    expect(overlap(widgets, "a", "turned")).toBe(false);
  });

  it("takes a line by its route, not by the rectangle between its ends", () => {
    const widgets = [
      box("a", 0, 0), box("b", 800, 800), line("l", "a", "b", { connectorShape: "straight" }),
      box("on", 400, 400), box("corner", 700, 100), box("c", 800, 0), box("d", 0, 800), line("cross", "c", "d"),
      line("same", "a", "c"),
    ];
    expect(overlap(widgets, "l", "on")).toBe(true);
    expect(overlap(widgets, "l", "corner")).toBe(false);
    expect(overlap(widgets, "l", "cross")).toBe(true);
    // Its own objects are touched, not covered.
    expect(overlap(widgets, "l", "a")).toBe(false);
    expect(overlap(widgets, "l", "same")).toBe(false);
  });

  it("does not cover anything with a line that lost an object", () => {
    const widgets = [box("a", 0, 0), line("l", "a", "gone")];
    expect(overlap(widgets, "l", "a")).toBe(false);
  });
});
