import { CommandError } from "./command-error.mjs";

// Keep the persisted schema closed. No markup interpretation, executable actions,
// server-reserved fields or references to objects outside the current room.
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fields(value, keys) {
  return isRecord(value) && Object.keys(value).every((key) => keys.includes(key));
}

function uuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

function text(value, max) {
  // PostgreSQL jsonb cannot represent NUL or unpaired surrogates.
  return typeof value === "string" && value.length <= max && !value.includes("\0") && value.isWellFormed();
}

function reference(value) {
  return text(value, 256) && Boolean(value.trim());
}

function isTarget(target) {
  switch (target?.kind) {
    case "overview":
      return fields(target, ["kind"]);
    case "widget":
      return fields(target, ["kind", "widgetId"]) && reference(target.widgetId);
    case "cell":
      return fields(target, ["kind", "frameId", "rowId", "columnId"]) &&
        [target.frameId, target.rowId, target.columnId].every(reference);
    case "rect":
      return fields(target, ["kind", "x", "y", "w", "h"]) &&
        [target.x, target.y, target.w, target.h].every(Number.isFinite) &&
        target.w > 0 && target.h > 0 && Number.isFinite(target.x + target.w) && Number.isFinite(target.y + target.h);
    default:
      return false;
  }
}

function stepProblem(stepId, code, message) {
  return Object.assign(new CommandError(code, message), { stepId });
}

function interval(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max && value % 100 === 0;
}

function isAnchor(value, target, effect) {
  if (value === null) return true; // Deliberate repair slot, never a dangling widget ID.
  if (value?.kind === "widget") return isTarget(value) && target.kind !== "cell";
  if (value?.kind !== "region" || effect === "reveal" ||
      !["rect", "widget"].includes(target.kind) || !fields(value, ["kind", "x", "y", "w", "h"])) return false;
  const { x, y, w, h } = value;
  return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
    x + w <= 1 && y + h <= 1 && x + w > x && y + h > y;
}

function cueProblem(stepId, cue, code, message) {
  return Object.assign(stepProblem(stepId, code, message), { cueId: uuid(cue?.id) ? cue.id : undefined });
}

function validateTiming(step, ids) {
  const { stepId, durationMs, accents, captions } = step;
  if (!interval(durationMs, 1000, 120000) || !Array.isArray(accents) || !Array.isArray(captions) ||
      accents.length > 40 || captions.length > 40) {
    throw stepProblem(stepId, "BAD_INPUT", "invalid duration or track length");
  }
  const available = new Map();
  for (const kind of ["accents", "captions"]) {
    let previousEnd = 0;
    for (const cue of step[kind]) {
      const fail = message => { throw cueProblem(stepId, cue, "BAD_INPUT", message); };
      if (!uuid(cue?.id) || ids.has(cue.id) ||
          !interval(cue.startMs, previousEnd, durationMs - 300) ||
          !interval(cue.endMs, cue.startMs + 300, durationMs)) fail("invalid track interval or identity");
      ids.add(cue.id);
      previousEnd = cue.endMs;
      if (kind === "accents") {
        if (!fields(cue, ["id", "startMs", "endMs", "anchor", "effect"]) ||
            !["outline", "dim", "blur", "reveal"].includes(cue.effect) ||
            !isAnchor(cue.anchor, step.target, cue.effect)) fail("invalid accent");
        available.set(cue.id, cue);
      } else {
        if (!fields(cue, ["id", "startMs", "endMs", "text", "linkedAccentId"]) ||
            !text(cue.text, 240) || !cue.text.trim()) fail("invalid caption");
        if (cue.linkedAccentId !== undefined) {
          const match = available.get(cue.linkedAccentId);
          if (!match || match.startMs !== cue.startMs || match.endMs !== cue.endMs) fail("invalid caption link");
          available.delete(match.id);
        }
      }
    }
  }
}

function validReview(entries) {
  return Array.isArray(entries) && entries.every(entry => fields(entry, ["key", "digest"]) &&
    reference(entry.key) && typeof entry.digest === "string" && /^[a-f0-9]{64}$/.test(entry.digest)) &&
    new Set(entries.map(entry => entry.key)).size === entries.length;
}

export function validateTourCommand(input) {
  if (!uuid(input?.requestId)) throw new CommandError("BAD_INPUT", "expected a request id");
  if (input.action === "delete" && fields(input, ["action", "tourId", "revision", "requestId"]) &&
      uuid(input.tourId) && uuid(input.revision)) return;
  const tour = input.tour;
  const timed = tour?.schema === 2;
  if (input.action !== "save" || !fields(input, ["action", "tour", "requestId", "reviewed"]) ||
      (input.reviewed !== undefined && (!timed || !validReview(input.reviewed))) ||
      !fields(tour, ["schema", "tourId", "revision", "title", "goal", "locale", "order", "byId"]) ||
      (!timed && tour.schema !== 1) || !uuid(tour.tourId) || !(tour.revision === null || uuid(tour.revision)) ||
      !text(tour.title, 120) || !tour.title.trim() || !text(tour.goal, 180) || !["ru", "en"].includes(tour.locale) ||
      !Array.isArray(tour.order) || tour.order.length > 100 || !tour.order.every(uuid) ||
      new Set(tour.order).size !== tour.order.length || !isRecord(tour.byId) ||
      Object.keys(tour.byId).length !== tour.order.length) {
    throw new CommandError("BAD_INPUT", "invalid tour");
  }
  const ids = new Set(tour.order);
  const timing = timed ? ["durationMs", "accents", "captions"] : ["seconds"];
  for (const id of tour.order) {
    const step = tour.byId[id];
    if (!fields(step, ["stepId", "title", "caption", "target", "point", ...timing]) ||
        step.stepId !== id || !text(step.title, 60) || !text(step.caption, 240) ||
        (!timed && (!Number.isInteger(step.seconds) || step.seconds < 1 || step.seconds > 120)) ||
        !isTarget(step.target) || (step.point !== undefined && !reference(step.point))) {
      throw stepProblem(id, "BAD_INPUT", "invalid step");
    }
    if (timed) validateTiming(step, ids);
  }
}

function checkAccents(step, widgets) {
  const revealAt = new Map();
  for (const { anchor, effect, startMs } of step.accents) {
    if (effect === "reveal" && anchor && !revealAt.has(anchor.widgetId)) revealAt.set(anchor.widgetId, startMs);
  }
  for (const cue of step.accents) {
    const { anchor } = cue;
    if (!anchor) continue;
    if (anchor.kind === "region") {
      if (step.target.kind === "rect") continue;
      const target = widgets.get(step.target.widgetId);
      if (target?.type !== "frame" || target.layout || target.rotation) {
        throw cueProblem(step.stepId, cue, "BAD_INPUT", "region requires a plain upright frame");
      }
      continue;
    }
    const item = widgets.get(anchor.widgetId);
    const refs = [anchor.widgetId];
    if (item?.type === "connector") refs.push(item.start?.item, item.end?.item);
    if (refs.some(id => !id || !widgets.get(id))) {
      throw cueProblem(step.stepId, cue, "TOUR_TARGET_MISSING", "choose a new accent target");
    }
    if (!["frame", "sticky_note", "text", "shape", "connector"].includes(item.type) ||
        item.layout || item.fileId || widgets.get(item.parentId)?.layout?.kind === "table" ||
        (item.type === "frame" && cue.effect === "reveal") ||
        refs.some(id => revealAt.get(id) > cue.startMs)) {
      throw cueProblem(step.stepId, cue, "BAD_INPUT", "unsupported or hidden accent target");
    }
  }
}

export function checkTourTargets(tour, widgets) {
  for (const stepId of tour.order) {
    const { target, point } = tour.byId[stepId];
    const frame = target.kind === "cell" ? widgets.get(target.frameId) : null;
    const table = frame?.type === "frame" ? frame.layout : null;
    if ((point && !widgets.get(point)) ||
        (target.kind === "widget" && !widgets.get(target.widgetId)) ||
        (target.kind === "cell" && (table?.kind !== "table" || table.active === false ||
          !Array.isArray(table.rows) || !table.rows.some((row) => row?.id === target.rowId) ||
          !Array.isArray(table.columns) || !table.columns.some((column) => column?.id === target.columnId)))) {
      throw stepProblem(stepId, "TOUR_TARGET_MISSING", "choose a new target");
    }
    if (tour.schema === 2) checkAccents(tour.byId[stepId], widgets);
  }
}
