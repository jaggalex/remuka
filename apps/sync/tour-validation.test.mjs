import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkTourTargets, validateTourCommand } from "./tour-validation.mjs";

function fixture() {
  const stepId = randomUUID();
  const accent = { id: randomUUID(), startMs: 0, endMs: 400, anchor: { kind: "widget", widgetId: "a" }, effect: "outline" };
  const caption = { id: randomUUID(), startMs: 0, endMs: 400, text: "Pay", linkedAccentId: accent.id };
  const step = {
    stepId, durationMs: 1500, title: "", caption: "", target: { kind: "widget", widgetId: "slide" },
    accents: [accent], captions: [caption],
  };
  const tour = {
    tourId: randomUUID(), revision: null, schema: 2, title: "Payment", goal: "", locale: "en",
    order: [stepId], byId: { [stepId]: step },
  };
  const request = { action: "save", requestId: randomUUID(), tour };
  const widgets = new Map([
    ["slide", { type: "frame" }],
    ["a", { type: "text" }],
    ["b", { type: "shape" }],
    ["edge", { type: "connector", start: { item: "a" }, end: { item: "b" } }],
  ]);
  const check = () => {
    validateTourCommand(request);
    checkTourTargets(tour, widgets);
  };
  return { request, tour, step, accent, caption, widgets, check };
}

describe("timed team tours", () => {
  it("accepts ordered touching intervals, explicit repair slots and unlinked titles", () => {
    const { step, accent, check } = fixture();
    step.accents.push({ ...accent, id: randomUUID(), startMs: 400, endMs: 700, anchor: null });
    step.captions.push({ id: randomUUID(), startMs: 600, endMs: 1500, text: "Line 1\nLine 2" });
    check();
  });

  it.each([
    ["unit", ({ step }) => { step.seconds = 1; }],
    ["duration", ({ step }) => { step.durationMs = 120100; }],
    ["grid", ({ accent }) => { accent.endMs = 301; }],
    ["minimum", ({ caption }) => { caption.endMs = 200; delete caption.linkedAccentId; }],
    ["step overflow", ({ caption }) => { caption.endMs = 1600; }],
    ["unknown effect", ({ accent }) => { accent.effect = "action"; }],
    ["overlap", ({ step, accent }) => { step.accents.push({ ...accent, id: randomUUID(), startMs: 300, endMs: 800 }); }],
    ["wrong track", ({ caption }) => { caption.linkedAccentId = randomUUID(); }],
    ["wrong interval", ({ caption }) => { caption.endMs = 500; }],
    ["empty caption", ({ caption }) => { caption.text = " "; }],
    ["long caption", ({ caption }) => { caption.text = "a".repeat(241); }],
    ["extra field", ({ accent }) => { accent.url = "external"; }],
    ["step id reused", ({ accent, step }) => { accent.id = step.stepId; }],
    ["duplicate id", ({ accent, caption }) => { caption.id = accent.id; }],
    ["unknown reference", ({ accent }) => { accent.anchor.widgetId = "other"; }],
    ["hidden frame", ({ accent }) => { accent.anchor.widgetId = "slide"; accent.effect = "reveal"; }],
    ["unsupported widget", ({ widgets }) => { widgets.get("a").type = "image"; }],
  ])("rejects %s with the failing step", (_, mutate) => {
    const f = fixture();
    mutate(f);
    expect(f.check).toThrow(expect.objectContaining({ stepId: f.step.stepId }));
  });

  it("rejects identities shared across steps and oversize tracks", () => {
    const { step, tour, check } = fixture();
    const id = randomUUID();
    tour.order.push(id);
    tour.byId[id] = { ...step, stepId: id };
    expect(check).toThrow(expect.objectContaining({ stepId: id }));
    tour.byId[id] = {
      ...step, stepId: id, durationMs: 120000, accents: [],
      captions: Array.from({ length: 40 }, (_, i) =>
        ({ id: randomUUID(), text: "Yes", startMs: 300 * i, endMs: 300 * (i + 1) })),
    };
    check();
    tour.byId[id].captions.push({ id: randomUUID(), startMs: 12000, endMs: 12300, text: "Extra" });
    expect(check).toThrow(expect.objectContaining({ stepId: id }));
  });

  it("requires both endpoints to exist and be visible before their edge is highlighted", () => {
    const { step, accent, widgets, check } = fixture();
    step.accents.push({ ...accent, id: randomUUID(), startMs: 400, endMs: 1500, effect: "reveal" });
    accent.anchor = { kind: "widget", widgetId: "edge" };
    expect(check).toThrow(expect.objectContaining({ cueId: accent.id }));
    step.accents.pop();
    check();
    widgets.delete("b");
    expect(check).toThrow(expect.objectContaining({ cueId: accent.id, code: "TOUR_TARGET_MISSING" }));
  });

  it("allows bounded relative regions only in a fixed rectangle or an upright simple frame", () => {
    const { step, accent, widgets, check } = fixture();
    accent.anchor = { kind: "region", x: .25, y: .25, w: .75, h: .25 };
    check();
    widgets.get("slide").rotation = 60;
    expect(check).toThrow();
    step.target = { kind: "rect", x: -40, y: 10, w: 100, h: 50 };
    check();
    for (const w of [0, -1, Infinity, .8]) {
      accent.anchor.w = w;
      expect(check).toThrow();
    }
    accent.anchor.w = .1;
    accent.effect = "reveal";
    expect(check).toThrow();
  });
});
