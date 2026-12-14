import { it, expect } from "vitest";
import type { Widget } from "@remo/model";
import { freshTour } from "./authorDraft";
import {
  tracks,
  problem,
  retime,
  removeClip,
  splitCaption,
  repair,
  travel,
  remember,
  freeRange,
  changeStep,
} from "./montage";
const one = () =>
  tracks({
    stepId: "step",
    seconds: 10,
    caption: "",
    title: "",
    target: { kind: "overview" },
    accents: [0, 1].map((i) => ({
      id: "a" + i,
      startMs: i * 2000,
      endMs: (i + 1) * 2000,
      anchor: { kind: "widget", widgetId: "deleted" },
      effect: "outline",
    })),
    captions: [0, 1].map((i) => ({
      id: "c" + i,
      startMs: i * 2000,
      endMs: (i + 1) * 2000,
      linkedAccentId: "a" + i,
      text: "Line " + i,
    })),
  });
it("moves both pairs at a cut, leaves a gap on request and rejects collisions atomically", () => {
  const s = one();
  const a = s.accents[0]!;
  const next = retime(s, a, { startMs: 0, endMs: 2800 }, true);
  expect(next.accents[1]!.startMs).toBe(2800);
  expect(next.captions[1]!.startMs).toBe(2800);
  expect(next.captions[0]!.endMs).toBe(2800);
  expect(problem(next, new Map())).toBeNull();
  expect(problem(retime(s, a, { startMs: 0, endMs: 2800 }), new Map())).toBe("tm.overlap");
  expect(retime(s, a, { startMs: 0, endMs: 1300 }).captions[1]!.startMs).toBe(2000);
  expect(s).toEqual(one());
});
it("moves captions with highlights, exchanges occupied slots and does not silently trim", () => {
  const s = one();
  const next = retime(s, s.captions[0]!, { startMs: 6000, endMs: 8000 });
  expect(next.accents[1]).toMatchObject({ id: "a0", startMs: 6000 });
  expect(problem({ ...next, durationMs: 7000 }, new Map())).toBe("tm.over");
  const swap = retime(s, s.accents[0]!, s.accents[1]!, false, s.accents[1]);
  expect(swap.captions.map((c) => c.id)).toEqual(["c1", "c0"]);
  expect(problem(swap, new Map())).toBeNull();
  expect(removeClip(s, "a0").captions[0]).not.toHaveProperty("linkedAccentId");
  expect(freeRange(s, "captions", 1000)).toEqual({ startMs: 4000, endMs: 6000 });
});
it("splits one linked caption into three independent intervals", () => {
  const s = one();
  const split = splitCaption(s, s.captions[0]!, 600);
  const { next } = splitCaption(split.next, split.second, 1400);
  expect(next.captions.slice(0, 3).map((c) => c.text)).toEqual(["Line 0", "", ""]);
  expect(next.captions.slice(0, 3).every((c) => !c.linkedAccentId)).toBe(true);
  expect(next.accents).toEqual(s.accents);
  expect(problem(next, new Map())).toBeNull();
  expect(problem(splitCaption(s, s.captions[0]!, 200).next, new Map())).toBe("tm.short");
});
it("renews only affected identities and undoes a whole route repair in one operation", () => {
  let tour = freshTour("ru", [{ kind: "overview" }, { kind: "overview" }]);
  for (const key of tour.order) tour = changeStep(tour, { ...one(), stepId: key });
  const widgets = [
    { type: "shape", id: "new", x: 0, y: 0, width: 100, height: 100 },
    { type: "frame", id: "f", x: 0, y: 0, width: 300, height: 300 },
  ] as Widget[];
  const old = tour.order[0]!;
  const fix = repair(tour, 0, widgets, "new", tour.byId[old]!.accents![0], true);
  expect(fix.affected).toEqual([1, 2]);
  for (const s of Object.values(fix.tour.byId)) {
    expect(s.accents![0]!.id).not.toBe("a0");
    expect(s.captions![0]!.linkedAccentId).toBe(s.accents![0]!.id);
  }
  const replace = repair(fix.tour, 0, widgets, "f");
  expect(replace.tour.byId[old]).toBeUndefined();
  expect(replace.tour.order[1]).toBe(tour.order[1]);
  const state = remember(
    { past: [], future: [], current: { tour, id: "", at: 0 } },
    { tour: fix.tour, id: "", at: 0 },
  );
  expect(travel(state, false).current.tour).toBe(tour);
  expect(travel(travel(state, false), true).current.tour).toBe(fix.tour);
});
