import { changeDuration } from "./authorDraft";
import { readTour, writeTour } from "./tourWire";
import { expect, it } from "vitest";
import { copyTour, dropStep, duplicateStep, freshTour, moveStep, replaceStep, tourDuration } from "./authorDraft";

it("keeps order stable across duplicate, move, replacement and removal without mutating the base revision", () => {
  const base = freshTour("ru", [{kind: "overview"}, {kind: "widget", widgetId: "note"}]);
  const first = base.order[0]!;
  const second = base.order[1]!;
  base.byId[second]!.caption = "Next";
  base.byId[second]!.point = "note";
  const copy = duplicateStep(base, second);
  const third = copy.order[2]!;
  expect(third).not.toBe(second);
  expect(moveStep(copy, third, 1)).toBe(copy);
  const changed = replaceStep(moveStep(copy, third, -1), second, {kind: "overview"});
  expect(changed.order.slice(0, 2)).toEqual([first, third]);
  expect(changed.byId[second]).toBeUndefined();
  const replacement = changed.byId[changed.order[2]!]!;
  expect(replacement.caption).toBe("Next");
  expect(replacement.point).toBeUndefined();
  const result = dropStep(changed, first);
  expect(Object.keys(result.byId).sort()).toEqual([...result.order].sort());
  expect(base.order).toEqual([first, second]);
  expect(base.byId[second]!.point).toBe("note");
});

it("gives a conflict copy fresh route and step IDs even with repeated targets", () => {
  const base = freshTour("en", Array.from({length: 5}, () => ({kind: "overview"})));
  base.revision = "old";
  const copy = copyTour(base, "Copy");
  expect(copy.revision).toBeNull();
  expect(copy.tourId).not.toBe(base.tourId);
  expect(copy.order.some(id => base.order.includes(id))).toBe(false);
  expect(new Set(copy.order).size).toBe(5);
  expect(tourDuration(copy)).toBe("1:15");
});

it("resizes whole-step highlights, preserves their captions and rekeys copies", () => {
  const tour = freshTour("en", [{ kind: "overview" }]);
  tour.schema = 2;
  const step = tour.byId[tour.order[0]!]!;
  const range = { startMs: 0, endMs: 15000 };
  step.durationMs = 15000;
  step.accents = [{ ...range, id: "mark", effect: "outline", anchor: { kind: "widget", widgetId: "shop" } }];
  step.captions = [{ ...range, id: "label", text: "Shop", linkedAccentId: "mark" }];
  const updated = changeDuration(step, 3.2);
  for (const partial of [0, 0.1, 121, 3.14]) {
    expect(changeDuration(changeDuration(step, partial), 3.2)).toEqual(updated);
  }
  expect(updated.accents![0]!.endMs).toBe(3200);
  expect(updated.captions![0]!.endMs).toBe(3200);
  expect(step.durationMs).toBe(15000);
  const copy = copyTour(tour, "Team");
  const item = copy.byId[copy.order[0]!]!;
  expect(item.accents![0]!.id).not.toBe("mark");
  expect(item.captions![0]!.linkedAccentId).toBe(item.accents![0]!.id);
  expect(item.captions![0]!.id).not.toBe("label");
  const wire = writeTour(copy);
  expect(wire.byId[item.stepId]).not.toHaveProperty("seconds");
  expect(readTour(wire)).toEqual(copy);
  const changed = replaceStep(copy, item.stepId, { kind: "cell", frameId: "f", rowId: "r", columnId: "c" });
  expect(changed.byId[changed.order[0]!]!.accents![0]!.anchor).toBeNull();
});

it("keeps unsaved stories ordinary when no timing remains, but never downgrades a saved one", () => {
  const tour = freshTour("en", [{ kind: "overview" }]);
  const original = structuredClone(tour);
  tour.schema = 2;
  Object.assign(tour.byId[tour.order[0]!]!, { durationMs: 15000, accents: [], captions: [] });
  expect(writeTour(tour)).toEqual(original);
  tour.revision = "saved";
  expect(writeTour(tour).schema).toBe(2);
});
