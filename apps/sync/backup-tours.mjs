/** ADR-345: the transport does not carry grants, agent instructions or feedback. */
import { randomUUID } from "node:crypto";
import { ANSWERS_PREFIX, EXTRA_TEXT_SUFFIXES } from "./answer-keys.mjs";
import { checkTourTargets, validateTourCommand } from "./tour-validation.mjs";

function requireValid(value) {
  if (!value) throw new Error("unresolved tour backup reference");
}

export function validTourSection(bundle) {
  try {
    const section = bundle.tours;
    if (bundle.version !== 4) return !Object.hasOwn(bundle, "tours");
    if (!section || ![1, 2].includes(section.schema) || Object.keys(section).length !== 2 ||
        !Array.isArray(section.items) || !section.items.length || section.items.length > 20 ||
        !Array.isArray(bundle.assets) || !bundle.widgets || Array.isArray(bundle.widgets)) return false;
    if (section.items.some(tour => tour?.schema === 2) !== (section.schema === 2)) return false;
    const widgets = new Map(Object.entries(bundle.widgets));
    for (const [key, item] of widgets) {
      if (!key || key !== item?.id || typeof item.type !== "string") return false;
    }
    const ids = new Set();
    for (const tour of section.items) {
      if (!tour?.revision || ids.has(tour.tourId) || Buffer.byteLength(JSON.stringify(tour)) > 256 * 1024) return false;
      validateTourCommand({ action: "save", requestId: tour.tourId, tour });
      checkTourTargets(tour, widgets);
      ids.add(tour.tourId);
    }
    return true;
  } catch {
    return false;
  }
}

function freshIds(ids) {
  const map = new Map();
  for (const id of ids) {
    requireValid(typeof id === "string" && id && !map.has(id));
    map.set(id, randomUUID());
  }
  return map;
}

function mapped(map, id) {
  const next = map?.get(id);
  requireValid(next);
  return next;
}

function cellIds(axes, value) {
  return {
    ...value,
    rowId: mapped(axes?.rows, value.rowId),
    columnId: mapped(axes?.columns, value.columnId),
  };
}

function remapKeys(record, keyOf) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [keyOf(key), value]));
}

function remapLayout(layout, axes) {
  const next = { ...layout };
  for (const key of ["rows", "columns"]) {
    next[key] = layout[key].map((axis) => ({ ...axis, id: mapped(axes[key], axis.id) }));
  }
  if (layout.spans) next.spans = layout.spans.map((span) => cellIds(axes, span));
  if (layout.appearance) {
    const appearance = structuredClone(layout.appearance);
    for (const overrides of [appearance, appearance.borders, appearance.paddings]) {
      for (const key of ["rows", "columns"]) {
        if (overrides?.[key]) overrides[key] = remapKeys(overrides[key], (id) => mapped(axes[key], id));
      }
      if (overrides?.cells) {
        overrides.cells = remapKeys(overrides.cells, (key) => {
          const [row, col] = key.split(":");
          return mapped(axes.rows, row) + ":" + mapped(axes.columns, col);
        });
      }
    }
    next.appearance = appearance;
  }
  return next;
}

function remapTour(source, objects, tables) {
  const steps = freshIds(source.order);
  const byId = {};
  for (const old of source.order) {
    const sourceStep = source.byId[old];
    const step = { ...sourceStep, stepId: mapped(steps, old) };
    const target = sourceStep.target;
    if (target.kind === "widget") step.target = { ...target, widgetId: mapped(objects, target.widgetId) };
    if (target.kind === "cell") step.target = {
      ...cellIds(tables.get(target.frameId), target), frameId: mapped(objects, target.frameId),
    };
    if (step.point) step.point = mapped(objects, step.point);
    if (source.schema === 2) {
      const accents = freshIds(sourceStep.accents.map(cue => cue.id));
      step.accents = sourceStep.accents.map(cue => ({
        ...cue,
        id: mapped(accents, cue.id),
        anchor: cue.anchor?.kind === "widget"
          ? { kind: "widget", widgetId: mapped(objects, cue.anchor.widgetId) }
          : cue.anchor,
      }));
      step.captions = sourceStep.captions.map(cue => ({
        ...cue,
        id: randomUUID(),
        ...(cue.linkedAccentId ? { linkedAccentId: mapped(accents, cue.linkedAccentId) } : {}),
      }));
    }
    byId[step.stepId] = step;
  }
  return {
    ...source, tourId: randomUUID(), revision: randomUUID(),
    order: [...steps.values()], byId,
  };
}

// All identity maps are constructed before touching the destination. A table owns
// its axes, so two frames can both have a "row-1" without sharing a mapping.
export function remapTourBackup(bundle) {
  const objects = freshIds(Object.keys(bundle.widgets));
  const tables = new Map();
  for (const item of Object.values(bundle.widgets)) {
    if (item.layout?.kind !== "table") continue;
    tables.set(item.id, {
      rows: freshIds(item.layout.rows.map((axis) => axis.id)),
      columns: freshIds(item.layout.columns.map((axis) => axis.id)),
    });
  }

  const widgets = {};
  const texts = {};
  const textDeltas = {};
  const meta = { coverFrameId: objects.get(bundle.meta?.coverFrameId) };
  for (const key of ["title", "deck_theme", "deck_format", "presentation_configured"]) {
    if (bundle.meta?.[key] !== undefined) meta[key] = bundle.meta[key];
  }
  for (const [old, id] of objects) {
    const item = { ...bundle.widgets[old], id };
    if (item.parentId) item.parentId = mapped(objects, item.parentId);
    if (item.cell) item.cell = cellIds(tables.get(bundle.widgets[old].parentId), item.cell);
    if (tables.has(old)) item.layout = remapLayout(item.layout, tables.get(old));
    if (item.type === "connector") {
      for (const end of ["start", "end"]) {
        item[end] = { ...item[end], item: mapped(objects, item[end]?.item) };
      }
    }
    if (item.link?.kind === "widget") item.link = { ...item.link, widgetId: mapped(objects, item.link.widgetId) };
    widgets[id] = item;
    for (const suffix of ["", ...EXTRA_TEXT_SUFFIXES]) {
      if (Object.hasOwn(bundle.texts ?? {}, old + suffix)) texts[id + suffix] = bundle.texts[old + suffix];
      if (Object.hasOwn(bundle.textDeltas ?? {}, old + suffix)) textDeltas[id + suffix] = bundle.textDeltas[old + suffix];
    }
    if (bundle.meta?.[ANSWERS_PREFIX + old] === "1") meta[ANSWERS_PREFIX + id] = "1";
  }
  const kanbans = {};
  for (const [old, state] of Object.entries(bundle.kanbans ?? {})) {
    kanbans[mapped(objects, old)] = { ...state, cards: remapKeys(state.cards ?? {}, (id) => mapped(objects, id)) };
  }
  const comments = bundle.comments?.map((thread) => {
    const anchor = thread.anchor;
    if (anchor?.kind !== "widget") return thread;
    // A discussion can outlive a deleted object. It must not attach to a destination object.
    return { ...thread, anchor: { ...anchor, widgetId: objects.get(anchor.widgetId) ?? randomUUID() } };
  });
  return {
    ...bundle, widgets, texts, textDeltas, meta, kanbans, comments,
    presentation: (bundle.presentation ?? []).map((id) => mapped(objects, id)),
    tours: { schema: bundle.tours.schema, items: bundle.tours.items.map((tour) => remapTour(tour, objects, tables)) },
  };
}
