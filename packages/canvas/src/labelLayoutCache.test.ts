import type { Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import { LabelLayoutCache } from "./labelLayoutCache";
import { DEFAULT_THEME, drawWidget } from "./render";

const shape: Widget = {
  id: "shape", type: "shape", x: 20, y: 30, parentId: null, width: 120, height: 66,
  content: "quarterly plan\nreview the timeline",
};

/** Give different fonts distinct advances and baselines, and record what the painter sends to Canvas. */
function paint(widget: Widget, cache?: LabelLayoutCache, family = "Test Sans", widthScale = 1) {
  let measurements = 0;
  const text: Array<{ value: string; x: number; y: number; font: string }> = [];
  const strokes: Array<[string, ...number[]]> = [];
  const state: Record<string, unknown> = { font: "10px sans-serif", globalAlpha: 1 };
  const saved: Array<Record<string, unknown>> = [];
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key];
      switch (key) {
        case "save": return () => saved.push({ ...target });
        case "restore": return () => Object.assign(target, saved.pop());
        case "getTransform": return () => ({ a: 1, b: 0 });
        case "measureText": return (value: string) => {
          measurements++;
          const font = String(target.font);
          const size = Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);
          const em = font.includes("Wide") || font.includes("bold") ? 0.75 : 0.5;
          return {
            width: value.length * size * em * widthScale,
            actualBoundingBoxAscent: size * 0.75,
            actualBoundingBoxDescent: size * 0.25,
          };
        };
        case "fillText": return (value: string, x: number, y: number) =>
          text.push({ value, x, y, font: String(target.font) });
        case "moveTo": case "lineTo":
          return (...points: number[]) => strokes.push([key, ...points]);
        default: return () => {};
      }
    },
  }) as unknown as CanvasRenderingContext2D;
  drawWidget(ctx, widget, 1, { theme: { ...DEFAULT_THEME, fontFamily: family, labelLayouts: cache } });
  expect(text.length).toBeGreaterThan(0);
  return { measurements, commands: { text, strokes } };
}

describe("label layout in the canvas painter", () => {
  it("reuses auto-fit and advances across translated document snapshots", () => {
    const cache = new LabelLayoutCache();
    const first = paint(shape, cache);
    expect(first.measurements).toBeGreaterThan(0);
    const moved = { ...shape, x: shape.x + 63, y: shape.y - 42 };
    const second = paint(moved, cache);
    expect(second.measurements).toBe(0);
    expect(second.commands).toEqual(paint(moved).commands);
    expect(second.commands.text).toEqual(first.commands.text.map(run => ({
      ...run, x: expect.closeTo(run.x + 63, 8), y: expect.closeTo(run.y - 42, 8),
    })));
  });

  it.each([
    ["input", { content: "Revised schedule" }],
    ["width", { width: 75 }],
    ["height", { height: 24 }],
    ["explicit font size", { style: { fontSize: 24 } }],
  ] as const)("recomputes the label after a change to its %s", (_kind, patch) => {
    const cache = new LabelLayoutCache();
    const before = paint(shape, cache);
    const edited = { ...shape, ...patch };
    const after = paint(edited, cache);
    expect(after.measurements).toBeGreaterThan(0);
    expect(after.commands.text).not.toEqual(before.commands.text);
    expect(after.commands).toEqual(paint(edited).commands);
  });

  it("recomputes for a changed family and a loaded face of the same family", () => {
    const cache = new LabelLayoutCache();
    paint(shape, cache);
    const wide = paint(shape, cache, "Wide Sans");
    expect(wide.measurements).toBeGreaterThan(0);
    expect(wide.commands).toEqual(paint(shape, undefined, "Wide Sans").commands);
    const loaded = paint(shape, new LabelLayoutCache(), "Wide Sans", 1.4);
    expect(loaded.measurements).toBeGreaterThan(0);
    expect(loaded.commands.text).not.toEqual(wide.commands.text);
    expect(loaded.commands).toEqual(paint(shape, undefined, "Wide Sans", 1.4).commands);
  });

  it("reads changed marks on the same text and reuses equivalent copied runs", () => {
    const cache = new LabelLayoutCache();
    const plain = { ...shape, runs: [{ text: "Estimate " }, { text: "then review" }] };
    const before = paint(plain, cache);
    const styled = { ...plain, runs: [{ text: "Estimate ", bold: true }, { text: "then review", code: true }] };
    const after = paint(styled, cache);
    expect(after.measurements).toBeGreaterThan(0);
    expect(after.commands.text).not.toEqual(before.commands.text);
    expect(after.commands).toEqual(paint(styled).commands);
    const copied = { ...styled, x: 150, runs: styled.runs.map(run => ({ ...run })) };
    const moved = paint(copied, cache);
    expect(moved.measurements).toBe(0);
    expect(moved.commands).toEqual(paint(copied).commands);
  });

  it("moves a block layout and repaints changed list markers", () => {
    const cache = new LabelLayoutCache();
    const block: Widget = {
      ...shape, height: 140,
      lines: [
        { block: "ordered", ordinal: 3, indent: 0, checked: false, runs: [{ text: "Review" }] },
        { block: "check", indent: 1, checked: false, runs: [{ text: "Approve" }] },
      ],
    };
    const first = paint(block, cache);
    expect(first.commands.text.map(run => run.value)).toContain("3.");
    const moved = { ...block, x: -30, y: 85 };
    const second = paint(moved, cache);
    expect(second.measurements).toBe(0);
    expect(second.commands).toEqual(paint(moved).commands);
    const updated = { ...moved, lines: block.lines!.map(line => (
      line.block === "check" ? { ...line, checked: true } : { ...line, ordinal: 10 }
    )) };
    const after = paint(updated, cache);
    expect(after.commands.text.map(run => run.value)).toContain("10.");
    expect(after.commands.strokes).not.toEqual(second.commands.strokes);
    expect(after.commands).toEqual(paint(updated).commands);
  });

  it("remeasures only the overflowing labels on repeated paints and admits a new viewport", () => {
    const cache = new LabelLayoutCache();
    const viewport = Array.from({ length: 2056 }, (_, index) => ({
      ...shape, id: `id-${index}`, content: `Label ${index}`,
    }));
    const misses = (visible: Widget[]) => {
      cache.beginFrame();
      return visible.filter(widget => paint(widget, cache).measurements > 0).map(widget => widget.id);
    };
    expect(misses(viewport)).toHaveLength(viewport.length);
    expect(misses(viewport)).toEqual(viewport.slice(2048).map(widget => widget.id));

    // Scrolling into new content makes the oldest objects that left the view replaceable.
    const next = viewport.slice(0, 12).map(widget => ({ ...widget, id: `next-${widget.id}` }));
    expect(misses(next)).toHaveLength(next.length);
    expect(misses(next)).toEqual([]);
    expect(misses([viewport[0]!])).toEqual([viewport[0]!.id]);
    cache.clear();
    expect(misses(next)).toHaveLength(next.length);
  });

  it("bounds retained label data when there are few objects with long link targets", () => {
    const cache = new LabelLayoutCache();
    const link = (id: number, chars: number) => ({
      ...shape, id: `link-${id}`, runs: [{ text: "Open", href: `https://example.test/${"a".repeat(chars)}` }],
    });
    const labels = Array.from({ length: 140 }, (_, i) => link(i, 8192));
    cache.beginFrame();
    for (const widget of labels) paint(widget, cache);
    cache.beginFrame();
    const hits = labels.filter(widget => paint(widget, cache).measurements === 0);
    expect(hits.length).toBeGreaterThan(100);
    expect(hits.length).toBeLessThan(128); // the marks and text share a 1,048,576-character budget

    const enormous = link(200, 17_000);
    cache.beginFrame();
    paint(enormous, cache);
    cache.beginFrame();
    expect(paint(enormous, cache).measurements).toBeGreaterThan(0);
  });
});
