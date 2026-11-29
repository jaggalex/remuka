import { describe, expect, it } from "vitest";
import { FLIP, type Camera } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { FLIP_BUDGET, FlipMotion } from "./flipMotion";

const camera: Camera = { x: 0, y: 0, zoom: 1 };
const viewport = { width: 1000, height: 800 };

const note = (
  id: string,
  side: "front" | "back",
  { parentId = "f1", x = 0 }: { parentId?: string | null; x?: number } = {},
): Widget =>
  ({
    id,
    type: "sticky_note",
    x,
    y: 0,
    width: 160,
    height: 180,
    parentId,
    side,
  }) as Widget;

const feed = (motion: FlipMotion, now: number, widgets: Widget[], calm = false) =>
  motion.update(now, widgets, { calm, camera, viewport });

describe("the flip clock (ADR-320 §4)", () => {
  it("does not turn a note that was already showing its side", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front")]);
    feed(motion, 16, [note("a", "front")]);
    expect(motion.frameOf("a", 16)).toBeNull();
    expect(motion.moving(16)).toBe(false);
  });

  it("does not turn on the first paint, even when the answers are already shown", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "back")]);
    expect(motion.frameOf("a", 0)).toBeNull();
  });

  it("turns a visible note when its confirmed side changes", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front")]);
    feed(motion, 1000, [note("a", "back")]);
    expect(motion.frameOf("a", 1000)).toMatchObject({ side: "front", scale: 1 });
    expect(motion.frameOf("a", 1100)).toMatchObject({ side: "back", scale: FLIP.edgeScale });
    expect(motion.moving(1100)).toBe(true);
    expect(motion.frameOf("a", 1220)).toBeNull();
    expect(motion.moving(1220)).toBe(false);
  });

  it("starts every note of the change on the same frame", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front"), note("b", "front")]);
    feed(motion, 500, [note("a", "back"), note("b", "back")]);
    const first = motion.frameOf("a", 560)!;
    const second = motion.frameOf("b", 560)!;
    expect(first.side).toBe(second.side);
    expect(first.scale).toBeCloseTo(second.scale, 10);
  });

  it("leaves a note outside the viewport on its confirmed side", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("far", "front", { x: 5000 })]);
    feed(motion, 500, [note("far", "back", { x: 5000 })]);
    expect(motion.frameOf("far", 500)).toBeNull();
  });

  it("does not turn a note carried into a section whose answers are shown", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front", { parentId: null })]);
    feed(motion, 500, [note("a", "back", { parentId: "f1" })]);
    expect(motion.frameOf("a", 500)).toBeNull();
  });

  it("draws the confirmed side at once with reduced motion", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front")]);
    feed(motion, 500, [note("a", "back")], true);
    expect(motion.frameOf("a", 500)).toBeNull();
    expect(motion.moving(500)).toBe(false);
  });

  it("skips the turn for a wall of paper", () => {
    const motion = new FlipMotion();
    const many = Array.from({ length: FLIP_BUDGET + 1 }, (_, index) =>
      note(`n${index}`, "front"),
    );
    feed(motion, 0, many);
    feed(
      motion,
      500,
      many.map((widget) => ({ ...widget, side: "back" }) as Widget),
    );
    expect(motion.readout(500)).toEqual([]);
    expect(motion.frameOf("n0", 500)).toBeNull();
  });

  it("finishes a reversed turn on the latest confirmed side", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front")]);
    feed(motion, 1000, [note("a", "back")]);
    const mid = motion.frameOf("a", 1050)!;
    expect(mid.side).toBe("front");
    expect(mid.scale).toBeLessThan(1);
    // The facilitator presses hide again while the sheet is still closing.
    feed(motion, 1050, [note("a", "front")]);
    const after = motion.frameOf("a", 1051)!;
    expect(after.side).toBe("front");
    // The paper continues from the angle it is at, not from flat.
    expect(after.scale).toBeCloseTo(mid.scale, 1);
    expect(motion.frameOf("a", 1051 + 120)).toBeNull();
  });

  it("forgets every note on a room switch", () => {
    const motion = new FlipMotion();
    feed(motion, 0, [note("a", "front")]);
    feed(motion, 500, [note("a", "back")]);
    motion.reset();
    feed(motion, 600, [note("a", "front")]);
    expect(motion.frameOf("a", 600)).toBeNull();
  });
});
