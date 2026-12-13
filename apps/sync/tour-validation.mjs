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

export function validateTourCommand(input) {
  if (!uuid(input?.requestId)) throw new CommandError("BAD_INPUT", "expected a request id");
  if (input.action === "delete" && fields(input, ["action", "tourId", "revision", "requestId"]) &&
      uuid(input.tourId) && uuid(input.revision)) return;
  const tour = input.tour;
  if (input.action !== "save" || !fields(input, ["action", "tour", "requestId"]) ||
      !fields(tour, ["schema", "tourId", "revision", "title", "goal", "locale", "order", "byId"]) ||
      tour.schema !== 1 || !uuid(tour.tourId) || !(tour.revision === null || uuid(tour.revision)) ||
      !text(tour.title, 120) || !tour.title.trim() || !text(tour.goal, 180) || !["ru", "en"].includes(tour.locale) ||
      !Array.isArray(tour.order) || tour.order.length > 100 || !tour.order.every(uuid) ||
      new Set(tour.order).size !== tour.order.length || !isRecord(tour.byId) ||
      Object.keys(tour.byId).length !== tour.order.length) {
    throw new CommandError("BAD_INPUT", "invalid tour");
  }
  for (const id of tour.order) {
    const step = tour.byId[id];
    if (!fields(step, ["stepId", "title", "caption", "seconds", "target", "point"]) ||
        step.stepId !== id || !text(step.title, 60) || !text(step.caption, 240) ||
        !Number.isInteger(step.seconds) || step.seconds < 1 || step.seconds > 120 ||
        !isTarget(step.target) || (step.point !== undefined && !reference(step.point))) {
      throw stepProblem(id, "BAD_INPUT", "invalid step");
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
  }
}
