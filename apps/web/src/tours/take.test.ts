import { expect, it } from "vitest";
import { emptyTake, finish, mark, pause, recordedStep, resume } from "./take";
const a = { kind: "widget" as const, widgetId: "a" };
const b = { ...a, widgetId: "b" };
const start = () => mark(emptyTake(), 10000, a, "outline");
it("starts on the first pick and excludes every pause", () => {
  const paused = pause(start(), 13000);
  expect(mark(paused, 14000, b, "blur")).toBe(paused);
  const next = mark(resume(paused, 16000), 17000, b, "dim");
  const result = finish(mark(next, 21000, a, "blur"), 22000);
  expect(result.elapsed).toBe(9000);
  expect(result.marks.map((m) => m.startMs)).toEqual([0, 4000, 8000]);
  expect(mark(result, 23000, a, "dim")).toBe(result);
});
it("discards rapid repeats and replaces a rapid new target without a zero-length tail", () => {
  expect(mark(start(), 10299, a, "blur").marks.map((m) => m.effect)).toEqual(["outline"]);
  const fast = mark(start(), 10299, b, "dim");
  expect(fast.marks.map((m) => m.anchor)).toEqual([b]);
  expect(finish(fast, 10299).elapsed).toBe(1000);
  expect(mark(fast, 10300, a, "dim").marks.map((m) => m.startMs)).toEqual([0, 300]);
  expect(finish(mark(start(), 12900, b, "dim"), 12902).elapsed).toBe(3200);
});
it("bounds both duration and event count", () => {
  expect(mark(start(), 129999, a, "dim")).toMatchObject({ phase: "review", elapsed: 120000, notice: "limit" });
  let take = start();
  for (let i = 1; i <= 42; i++) take = mark(take, 10000 + i * 500, b, "outline");
  expect(take.marks).toHaveLength(40);
  expect(take.phase).toBe("review");
  expect(take.elapsed).toBe(19800);
});
it("preserves free text, detaches old links and repairs only the missing object", () => {
  const step = {
    stepId: "s",
    title: "Title",
    target: { kind: "overview" as const },
    seconds: 15,
    caption: "Intro",
    captions: [{ id: "old", linkedAccentId: "x", text: "Keep", startMs: 1200, endMs: 5200 }],
  };
  const take = finish(mark(start(), 11000, b, "dim"), 12000);
  const result = recordedStep(step, take, false, (m) => m.anchor === b);
  expect(result.durationMs).toBe(5200);
  expect(result.captions![0]).not.toHaveProperty("linkedAccentId");
  expect(result.accents!.map((m) => m.anchor)).toEqual([null, b]);
  expect(recordedStep(step, take, true, () => true)).toMatchObject({ captions: [], seconds: 2, caption: "Intro" });
  expect(step.captions[0]!.linkedAccentId).toBe("x");
});

it("measures rapid input before rounding either pick to a grid boundary", () => {
  const first = mark(start(), 10349, b, "outline");
  expect(mark(first, 10648, a, "outline").marks.map((m) => m.startMs)).toEqual([0, 300]);
  expect(mark(first, 10649, a, "outline").marks.map((m) => m.startMs)).toEqual([0, 300, 600]);
});

it("keeps every interval within bounds across a long sequence of picks and pauses", () => {
  for (let stride = 1; stride < 4800; stride += 47) {
    let state = start();
    for (let i = 1; i < 60; i++) {
      const time = 10000 + i * stride;
      state = mark(state, time, i % 2 ? a : b, "dim");
      if (i % 5 === 0) state = resume(pause(state, time), time + stride / 2);
    }
    const end = finish(state, 10000 + 60 * stride);
    expect(end.elapsed).toBeLessThanOrEqual(120000);
    expect(end.marks.length).toBeLessThanOrEqual(40);
    for (const [index, m] of end.marks.entries()) {
      expect(m.startMs % 100).toBe(0);
      expect((end.marks[index + 1]?.startMs ?? end.elapsed) - m.startMs).toBeGreaterThanOrEqual(300);
    }
  }
});
