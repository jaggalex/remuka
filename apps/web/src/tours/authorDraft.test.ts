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
