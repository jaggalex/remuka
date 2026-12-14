import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { reviewTour } from "./tour-review.mjs";
import { Y } from "./y.mjs";

const widget = (widgetId) => ({ kind: "widget", widgetId });

function setup(anchor = widget("left")) {
  const doc = new Y.Doc();
  const widgets = doc.getMap("widgets");
  const texts = doc.getMap("texts");
  const update = (id, attrs) => widgets.set(id, { ...widgets.get(id), id, ...attrs });
  update("frame", { type: "frame", x: 0, y: 0, width: 800, height: 600, title: "Do not store" });
  for (const [id, x] of [["left", -150], ["right", 150]]) {
    update(id, { type: "shape", x, y: 0, width: 100, height: 80, parentId: "frame" });
    texts.set(id, new Y.Text("Do not store"));
  }
  update("link", { type: "connector", start: { item: "left" }, end: { item: "right" }, arrow: "end" });
  const stepId = randomUUID();
  const accentId = randomUUID();
  const step = { stepId, target: widget("frame"), accents: [{ id: accentId, anchor }] };
  const tour = { schema: 2, order: [stepId], byId: { [stepId]: step } };
  const review = (prev, entries) => reviewTour(doc, tour, prev, entries);
  const { basis } = review();
  return { review, widgets, texts, update, basis, step, stepId, accentId };
}

it("reviews visible front text once per affected step, preserving separate route baselines", () => {
  const { review, basis, texts, update, step, stepId, accentId } = setup();
  const front = texts.get("left");
  front.format(0, 2, { bold: true });
  update("left", { x: -30, width: 80, content: "stale copy" });
  texts.set("left#back", new Y.Text("Private"));
  texts.set("left#notes", new Y.Text("Speaker"));
  texts.get("right").insert(0, "Other");
  expect(review(basis)).toEqual({ basis, issues: [] });
  front.insert(0, "Check ");
  const first = review(basis);
  expect(first.issues).toMatchObject([{ stepId, accentId, status: "changed" }]);
  expect(JSON.stringify(first)).not.toMatch(/Private|Speaker|Do not store|Check|left/);
  step.caption = "New caption";
  step.accents[0].startMs = 200;
  expect(review(first.basis)).toEqual(first);
  const ack = first.issues.map(({ key, digest }) => ({ key, digest }));
  const accepted = review(basis, ack);
  expect(review(accepted.basis).issues).toEqual([]);
  expect(review(basis).issues).toEqual(first.issues);
  front.insert(0, "Updated again ");
  expect(() => review(basis, ack)).toThrowError(expect.objectContaining({ code: "TOUR_CONFLICT", status: 409 }));
  expect(() => review(basis, [{ ...ack[0], key: "unknown" }])).toThrowError(/review/);
});

it("tracks membership, illustration, shape and explicit paint, without requiring an edit on movement", () => {
  const { review, update, basis } = setup();
  for (const [k, v] of Object.entries({
    parentId: "other", frontVisual: { kind: "emoji", value: "👩🏽‍💻" },
    shapeKind: "circle", style: { fillColor: "#32ff20" },
  })) {
    update("left", { [k]: v });
    expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
    update("left", { [k]: k === "parentId" ? "frame" : undefined });
    expect(review(basis).issues).toEqual([]);
  }
});

it("keeps the old digest when an object moves out of frame, vanishes, or reappears with a different kind", () => {
  const { review, update, basis, widgets, step } = setup();
  const original = widgets.get("left");
  update("left", { x: 650 });
  const outside = review(basis);
  expect(outside.issues).toMatchObject([{ status: "repair" }]);
  expect(outside.basis).toEqual(basis);
  expect(() => review(basis, outside.issues)).toThrowError(/review/);
  widgets.delete("left");
  update("replacement", original);
  expect(review(basis).issues).toMatchObject([{ status: "repair" }]);
  update("left", { ...original, type: "text" });
  expect(review(basis).issues).toMatchObject([{ status: "repair" }]);
  widgets.set("left", original);
  expect(review(basis).issues).toEqual([]);
  step.accents[0].anchor = null;
  expect(review(basis).issues).toMatchObject([{ status: "repair" }]);
  step.accents = [];
  expect(Object.keys(review(basis).basis)).toHaveLength(1);
});

it("checks connector direction, endpoint meaning and presence even without a connector rectangle", () => {
  const { review, basis, update, texts, widgets } = setup(widget("link"));
  update("left", { x: -60 });
  expect(review(basis).issues).toEqual([]);
  update("link", { arrow: "start" });
  expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
  update("link", { arrow: "end" });
  texts.get("left").insert(0, "Other endpoint title");
  expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
  widgets.delete("left");
  expect(review(basis).issues).toMatchObject([{ status: "repair" }]);
});

it("computes membership in frame-local regions and falls back to manual review on dense scenes", () => {
  const { review, basis, update } = setup({ kind: "region", x: 0, y: 0, w: 0.4, h: 1 });
  update("right", { x: 200 });
  update("left", { x: -149 });
  expect(review(basis).issues).toEqual([]);
  update("left", { x: -100 });
  expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
  for (let i = 0; i <= 200; i++) update("shape" + i, { type: "shape", x: -200, y: 0, width: 1, height: 1 });
  expect(review(basis).issues).toMatchObject([{ status: "manual" }]);
});

it("reports removed pointers and table axes, ignoring members of other cells", () => {
  const { review, step, update, widgets, texts } = setup();
  step.accents = [];
  step.point = "right";
  step.target = { kind: "cell", frameId: "frame", rowId: "r1", columnId: "c1" };
  const layout = { kind: "table", rows: [{ id: "r1" }], columns: [{ id: "c1" }] };
  update("frame", { layout });
  update("left", { cell: { rowId: "r1", columnId: "c1" } });
  const { basis } = review();
  update("other", { type: "shape", parentId: "frame", cell: { rowId: "r2", columnId: "c1" } });
  expect(review(basis).issues).toEqual([]);
  texts.get("left").insert(0, "Edited");
  expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
  widgets.delete("right");
  update("frame", { layout: { ...layout, rows: [] } });
  expect(review(basis).issues.map(item => item.status)).toEqual(["repair", "repair"]);
});

it("uses top-left coordinates for a viewport but centered coordinates for a widget", () => {
  const { review, update, step } = setup();
  step.target = { kind: "rect", x: 0, y: 0, w: 100, h: 100 };
  update("left", { x: 90, y: 90, width: 10, height: 10 });
  expect(review().issues).toEqual([]);
  step.accents[0].anchor = { kind: "region", x: .8, y: .8, w: .2, h: .2 };
  const { basis } = review();
  update("left", { x: -20, y: -20 });
  expect(review(basis).issues).toMatchObject([{ status: "changed" }]);
  step.accents[0].anchor = widget("left");
  expect(review().issues).toMatchObject([{ status: "repair" }]);
});

it("asks to review the accent when the sticker drawing changes", () => {
  const { review, update, stepId, accentId } = setup();
  update("left", { type: "sticky_note", frontVisual: { kind: "art", key: "v1/goal" } });
  const { basis } = review();
  update("left", { frontVisual: { kind: "emoji", value: "🎯" } });
  expect(review(basis).issues).toMatchObject([{ stepId, accentId, status: "changed" }]);
});
