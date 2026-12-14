import { expect, it } from "vitest";
import { readWidget, type Widget } from "@remo/model";
import { stickerArtKeys } from "@remo/model/front-visual";
import art from "./stickerArt.v1.json";
import { stickerVisualTop } from "./stickerVisual";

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

it("reserves at most 40 percent and gives all space back to long text", () => {
  const top = (widget: Widget) => stickerVisualTop(widget, 20, "sans-serif", ctx);
  expect(top(base)).toBe(80);
  expect(top({ ...base, content: "Text\n".repeat(5) })).toBeLessThan(80);
  expect(top({ ...base, content: "Text\n".repeat(12) })).toBe(0);
  expect(top({ ...base, width: 16 })).toBe(0);
  expect(top({ ...base, type: "shape" })).toBe(0);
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
