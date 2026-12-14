import { expect, it } from "vitest";
import { readWidget, type Widget } from "@remo/model";
import { stickerArtKeys } from "@remo/model/front-visual";
import art from "./stickerArt.v1.json";
import { stickerVisualLayout } from "./stickerVisual";

const ctx = {
  save() {},
  restore() {},
  measureText(value: string) {
    return { width: value.length * 10 };
  },
} as unknown as CanvasRenderingContext2D;
const base: Widget = {
  id: "a",
  type: "sticky_note",
  parentId: null,
  x: 0,
  y: 0,
  width: 200,
  height: 200,
  style: { fontSize: 18 },
  frontVisual: { kind: "art", key: "v1/idea" },
  content: "Idea",
};

const layout = (widget: Widget) => stickerVisualLayout(widget, 20, "sans-serif", ctx);

it("centres the pair and moves art up for more lines without widening the gap", () => {
  for (const count of [1, 2, 3]) {
    const result = layout({ ...base, content: Array(count).fill("Idea").join("\n") })!;
    const firstLine = (base.height + result.textTop - count * 23) / 2;
    const leading = result.centerY - result.size / 2;
    expect(result.size).toBe(72);
    expect(leading).toBeGreaterThanOrEqual(17);
    expect(firstLine - leading - result.size).toBeCloseTo(9);
    expect((leading + firstLine + count * 23) / 2).toBeCloseTo(97);
  }
});

it("keeps the gap for explicit vertical alignment", () => {
  for (const textVAlign of ["top", "bottom"] as const) {
    const result = layout({ ...base, style: { ...base.style, textVAlign } })!;
    const firstLine = textVAlign === "top" ? result.textTop + 14 : 200 - 14 - 23;
    expect(firstLine - result.centerY - result.size / 2).toBeCloseTo(9);
  }
});

it("centres standalone artwork and gives priority to longer captions", () => {
  expect(layout({ ...base, content: "" })?.centerY).toBe(100);
  const editing = stickerVisualLayout({ ...base, content: "" }, 20, "sans-serif", ctx, true);
  expect(editing).toEqual(layout(base));
  expect(layout({ ...base, content: "Text\n".repeat(4) })!.size).toBeLessThan(72);
  expect(layout({ ...base, content: "Text\n".repeat(12) })).toBeNull();
  expect(layout({ ...base, width: 16 })).toBeNull();
  expect(layout({ ...base, type: "shape" })).toBeNull();
});

it("has art for every built-in key and preserves text on unsupported inputs", () => {
  expect(Object.keys(art.drawings).sort()).toEqual([...stickerArtKeys].sort());
  for (const frontVisual of [
    { kind: "art", key: "v2/future" },
    { kind: "emoji", value: "<img>" },
  ]) {
    const note = readWidget({ ...base, frontVisual }, "a");
    expect(note?.content).toBe("Idea");
    expect(note?.frontVisual).toBeUndefined();
  }
});
