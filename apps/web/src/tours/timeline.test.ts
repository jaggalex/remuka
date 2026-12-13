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
  expect(sample(line, 75000)).toEqual({index: 4, fraction: 1, done: true});
  expect(sample(line, 90000)).toEqual({index: 4, fraction: 1, done: true});
});
