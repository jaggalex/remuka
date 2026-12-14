import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { buildTourSnapshot } from "./tour-snapshot.mjs";
import { Y } from "./y.mjs";

function room() {
  const doc = new Y.Doc();
  const widgets = doc.getMap("widgets");
  const texts = doc.getMap("texts");
  const box = { x: 12, y: 23, width: 250, height: 350 };
  widgets.set("PRIVATE_FRAME", { ...box, id: "PRIVATE_FRAME", type: "frame", title: "Roadmap" });
  widgets.set("PRIVATE_NOTE", {
    ...box,
    id: "PRIVATE_NOTE",
    type: "sticky_note",
    content: "PRIVATE_FALLBACK",
    parentId: "PRIVATE_FRAME",
    name: "PRIVATE_NAME",
    createdBy: "PRIVATE_AUTHOR",
    style: { color: "#abcdef", data: "PRIVATE_DATA" },
    link: { kind: "url", href: "PRIVATE_HREF" },
  });
  widgets.set("PRIVATE_SIBLING", {
    ...box,
    id: "PRIVATE_SIBLING",
    type: "image",
    fileId: "PRIVATE_FILE",
    parentId: "PRIVATE_FRAME",
  });
  texts.set("PRIVATE_NOTE#back", new Y.Text("PRIVATE_BACK"));
  texts.set("PRIVATE_NOTE#notes", new Y.Text("PRIVATE_SPEAKER"));
  texts.set("PRIVATE_NOTE", new Y.Text("PRIVATE_OLD"));
  const text = texts.get("PRIVATE_NOTE");
  text.delete(0, text.length);
  text.insert(0, "Hello", { link: "PRIVATE_URL" });
  const steps = [
    { kind: "overview" },
    { kind: "widget", widgetId: "PRIVATE_NOTE" },
    { kind: "widget", widgetId: "PRIVATE_NOTE" },
    { kind: "rect", x: 1, y: 1, w: 22, h: 44 },
  ].map((target) => ({ stepId: randomUUID(), target, title: "Visit", caption: "Only this", seconds: 4 }));
  steps[0].point = "PRIVATE_FRAME";
  const tour = {
    schema: 1,
    tourId: randomUUID(),
    revision: randomUUID(),
    title: "Plan",
    goal: "Review",
    locale: "en",
    order: steps.map((s) => s.stepId),
    byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
  };
  return { doc, tour, widgets, steps, text };
}

it("ships only public fronts with fresh identifiers and stable repeated references", () => {
  const { doc, tour, text } = room();
  const result = buildTourSnapshot(doc, tour);
  text.insert(0, "PRIVATE_LATER");
  const bytes = JSON.stringify(result);
  for (const key of ["PRIVATE_", tour.tourId, tour.revision, ...tour.order]) expect(bytes).not.toContain(key);
  expect(result.widgets).toHaveLength(2);
  const [frame, note] = result.widgets;
  expect(note).toMatchObject({ content: "Hello", style: { color: "#abcdef" }, parentId: null });
  const steps = result.tour.order.map((id) => result.tour.byId[id]);
  expect(steps[0].point).toBe(frame.id);
  expect(steps[1].target.widgetId).toBe(note.id);
  expect(steps[2].target).toEqual(steps[1].target);
  expect(buildTourSnapshot(doc, tour).widgets[0].id).not.toBe(frame.id);
});

it("blocks missing targets, unsupported content and ambiguous front keys before activation", () => {
  for (const target of ["gone", "PRIVATE_SIBLING", "PRIVATE_NOTE#back", "table", "huge", "embed", "cell"]) {
    const { doc, tour, widgets, steps, text } = room();
    const base = widgets.get("PRIVATE_NOTE");
    widgets.set("PRIVATE_NOTE#back", { ...base, id: "PRIVATE_NOTE#back" });
    if (target === "cell") steps[1].target = { kind: "cell", frameId: "x", rowId: "r", columnId: "c" };
    else if (target === "embed") text.insertEmbed(0, { kind: "attachment" });
    else if (target === "table")
      widgets.set("PRIVATE_FRAME", { ...widgets.get("PRIVATE_FRAME"), layout: { kind: "table" } });
    else if (target === "huge") text.insert(0, "x".repeat(16001));
    else steps[1].target.widgetId = target;
    expect(() => buildTourSnapshot(doc, tour)).toThrow("review the public tour targets");
  }
});

it("expands only opted-in step frames and remaps internal diagram links", () => {
  const { doc, tour, widgets, steps } = room();
  const box = { x: 40, y: 50, width: 100, height: 50, parentId: "PRIVATE_FRAME" };
  const add = (id, type, extra = {}) => widgets.set(id, { ...box, id, type, ...extra });
  add("PRIVATE_TEXT", "text", { content: "PRIVATE_OLD", notes: "PRIVATE_NOTES" });
  doc.getMap("texts").set("PRIVATE_TEXT", new Y.Text("Heading"));
  add("PRIVATE_SHAPE", "shape", { content: "Next", shapeKind: "diamond" });
  add("PRIVATE_OVERLAP", "text", { content: "PRIVATE_ORPHAN", parentId: null });
  add("PRIVATE_NESTED", "frame", { title: "PRIVATE_SUBFRAME" });
  add("PRIVATE_NESTED_TEXT", "text", { parentId: "PRIVATE_NESTED", content: "PRIVATE_FOOTER" });
  const start = { item: "PRIVATE_SHAPE", side: "left", note: "PRIVATE_META" };
  add("PRIVATE_LINK", "connector", { start, end: { item: "PRIVATE_NOTE" }, arrow: "end" });
  add("PRIVATE_OUTSIDE", "connector", { start, end: { item: "PRIVATE_OVERLAP" }, content: "PRIVATE_LINE" });
  const options = { includeFrameContents: true, review: { omitted: 0 } };
  // A pointer to a frame is not permission to include its contents.
  expect(buildTourSnapshot(doc, tour, options).widgets).toHaveLength(2);
  steps[3].target = { kind: "widget", widgetId: "PRIVATE_FRAME" };
  expect(buildTourSnapshot(doc, tour).widgets).toHaveLength(2);
  const snap = buildTourSnapshot(doc, tour, options);
  expect(options.review.omitted).toBe(3);
  expect(JSON.stringify(snap)).not.toContain("PRIVATE_");
  expect(snap.widgets).toHaveLength(5);
  const [frame, note, heading, shape, edge] = snap.widgets;
  expect(heading).toMatchObject({ content: "Heading", parentId: frame.id });
  expect(shape).toMatchObject({ shapeKind: "diamond", parentId: frame.id });
  expect(note).toMatchObject({ content: "Hello", parentId: frame.id });
  expect(edge.start).toEqual({ item: shape.id, side: "left" });
  expect(edge.end).toEqual({ item: note.id });
});

it("maps only projected timed references, including linked captions and internal edges", () => {
  const { doc, tour, widgets, steps } = room();
  const { stepId } = steps[0];
  const id = randomUUID();
  const caption = randomUUID();
  const span = { startMs: 1000, endMs: 1500 };
  const anchor = { kind: "widget", widgetId: "PRIVATE_NOTE" };
  const step = {
    stepId, title: "Visit", caption: "", durationMs: 1700, target: { kind: "widget", widgetId: "PRIVATE_FRAME" },
    accents: [{ id, ...span, effect: "reveal", anchor }],
    captions: [{ id: caption, ...span, text: "Hi", linkedAccentId: id }],
  };
  Object.assign(tour, { schema: 2, order: [stepId], byId: { [stepId]: step } });
  const build = () => buildTourSnapshot(doc, tour, { includeFrameContents: true });
  expect(() => buildTourSnapshot(doc, tour)).toThrowError(expect.objectContaining({ stepId }));
  widgets.set("PRIVATE_B", { ...widgets.get("PRIVATE_NOTE"), id: "PRIVATE_B", content: "B" });
  widgets.set("PRIVATE_EDGE", { id: "PRIVATE_EDGE", type: "connector", parentId: "PRIVATE_FRAME",
    start: { item: "PRIVATE_NOTE" }, end: { item: "PRIVATE_B" } });
  for (const type of ["sticky_note", "connector"]) {
    if (type === "connector") Object.assign(anchor, { widgetId: "PRIVATE_EDGE" });
    const release = build();
    const published = release.tour.byId[release.tour.order[0]];
    expect(release.schema).toBe(2);
    expect(published.accents[0].anchor.widgetId).toBe(release.widgets.find(w => w.type === type).id);
    expect(published.captions[0].linkedAccentId).toBe(published.accents[0].id);
    for (const key of ["PRIVATE_", stepId, tour.tourId, id, caption]) expect(JSON.stringify(release)).not.toContain(key);
  }
  widgets.set("PRIVATE_B", { ...widgets.get("PRIVATE_B"), parentId: null });
  expect(build).toThrow();
  anchor.widgetId = "PRIVATE_B";
  expect(build).toThrow();
  step.accents[0].effect = "dim";
  step.accents[0].anchor = { kind: "region", x: 0, y: 0, w: 0.5, h: 0.5 };
  expect(build().widgets).toHaveLength(2);
  expect(() => buildTourSnapshot(doc, tour)).toThrow();
  doc.destroy();
});

it("freezes only approved sticker art without requiring timing on a simple route", () => {
  const { doc, tour, widgets } = room();
  const note = widgets.get("PRIVATE_NOTE");
  const original = buildTourSnapshot(doc, tour);
  const frontVisual = { kind: "art", key: "v1/idea" };
  widgets.set(note.id, { ...note, frontVisual, style: { stickySize: "S", fontSize: 19, textAlign: "right", notes: "PRIVATE" } });
  widgets.set("PRIVATE_FRAME", { ...widgets.get("PRIVATE_FRAME"), frontVisual });
  const result = buildTourSnapshot(doc, tour);
  expect(original.schema).toBe(1);
  expect(original.widgets[1].frontVisual).toBeUndefined();
  expect(result.schema).toBe(2);
  expect(result.tour.schema).toBe(1);
  expect(result.widgets[0].frontVisual).toBeUndefined();
  expect(result.widgets[1].frontVisual).toEqual(frontVisual);
  expect(result.widgets[1].style).toEqual({ stickySize: "S", fontSize: 19, textAlign: "right" });
  for (const value of [{ ...frontVisual, key: "v2/missing" }, { ...frontVisual, url: "PRIVATE" }]) {
    widgets.set(note.id, { ...note, frontVisual: value });
    expect(() => buildTourSnapshot(doc, tour)).toThrow(expect.objectContaining({ code: "TOUR_VISUAL_UNSUPPORTED" }));
  }
});
