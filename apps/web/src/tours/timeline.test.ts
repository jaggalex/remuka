import { expect, it } from "vitest";
import type { Tour, TourStep } from "../tourTypes";
import { sample, timeline } from "./timeline";

function example(): Tour {
  const order = ["overview", "detail", "organize", "author", "recipient"];
  const byId: Record<string, TourStep> = {};
  order.forEach((stepId, index) => {
    byId[stepId] = {
      stepId, seconds: [10, 14, 16, 20, 15][index]!, target: {kind: "overview"}, title: stepId, caption: "",
    };
  });
  return {schema: 1, tourId: "t", title: "Test", locale: "en", goal: "", revision: null, order, byId};
}

it("opens the same step by fixed ID and active time, including exact boundaries", () => {
  const tour = example();
  const line = timeline(tour);
  const direct = tour.order.indexOf("organize");
  expect(sample(line, 23999).index).toBe(1);
  expect(sample(line, 24000).index).toBe(direct);
  expect(sample(line, line.steps[direct]!.start).index).toBe(direct);
  expect(sample(line, 39999).index).toBe(direct);
  expect(sample(line, 40000).index).toBe(3);
});

it("ends five scenes at 75 s even if a frame misses multiple transitions", () => {
  const line = timeline(example());
  expect(sample(line, 100)).toMatchObject({index: 0, done: false});
  expect(sample(line, 67000)).toMatchObject({index: 4, done: false});
  expect(sample(line, 74999).done).toBe(false);
  expect(sample(line, 75000)).toMatchObject({index: 4, fraction: 1, done: true, offsetMs: 14999});
  expect(sample(line, 90000)).toMatchObject({index: 4, fraction: 1, done: true, offsetMs: 14999});
});

it("samples paired and independent tracks from any position, holding only the last instant at the end", () => {
  const tour = example();
  tour.schema = 2;
  const step = tour.byId.detail!;
  const anchor = {kind: "widget" as const, widgetId: "bank"};
  step.durationMs = 12400;
  step.accents = [
    {id: "open", anchor, startMs: 4000, endMs: 8500, effect: "reveal"},
    {id: "look", anchor, startMs: 9000, endMs: 12400, effect: "dim"},
  ];
  step.captions = [
    {id: "a", startMs: 4000, endMs: 8500, text: "Bank", linkedAccentId: "open"},
    {id: "b", startMs: 8500, endMs: 10000, text: "Check"},
  ];
  const line = timeline(tour);
  const at = (offset: number) => sample(line, 10000 + offset).cues!;
  expect(line.steps[2]!.start).toBe(22400);
  expect(at(3999.99).hidden.has("bank")).toBe(true);
  expect(at(4000).hidden.size).toBe(0);
  expect(at(4000).accent?.id).toBe("open");
  expect(at(8499).caption?.id).toBe("a");
  expect(at(8500).accent).toBeUndefined();
  expect(at(8500).caption?.id).toBe("b");
  expect(at(8500).hidden).toBe(at(4000).hidden);
  expect(at(9000).accent?.id).toBe("look");
  expect(at(12399).caption).toBeUndefined();
  expect(at(12400).accent).toBeUndefined();
  expect(at(0).hidden.has("bank")).toBe(true);
  expect(at(0).accent).toBeUndefined();
  tour.order = ["detail"];
  expect(sample(timeline(tour), 20000)).toMatchObject({
    done: true, offsetMs: 12399, cues: {accent: {id:"look"}},
  });
});

it("does not conceal a revealed object on later references", () => {
  const tour = example();
  const anchor = {kind: "widget" as const, widgetId: "shop"};
  tour.byId.overview!.accents = [
    {id:"first", anchor, startMs:0, endMs:500, effect:"reveal"},
    {id:"again", anchor, startMs:4000, endMs:5000, effect:"reveal"},
  ];
  const line = timeline(tour);
  for (const time of [4000, 3000, 0, 9999, 4500, 500]) {
    expect(sample(line, time).cues!.hidden.size).toBe(0);
  }
});
