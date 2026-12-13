import { randomUUID } from "node:crypto";
import { widgetIdOfTextKey } from "./answer-keys.mjs";
import { CommandError } from "./command-error.mjs";
import { validateTourCommand } from "./tour-validation.mjs";
import { Y } from "./y.mjs";

function refuse(stepId, code = "TOUR_UNSUPPORTED") {
  throw Object.assign(new CommandError(code, "review the public tour targets"), { stepId });
}

function front(doc, source, stepId) {
  const value = doc.getMap("texts").get(source.id);
  if (value == null) return typeof source.content === "string" ? source.content : "";
  if (!(value instanceof Y.Text)) refuse(stepId);
  // Drop formatting, URLs and all other mark metadata. Embedded objects require
  // their own publication policy, so do not flatten them into misleading text.
  return value
    .toDelta()
    .map(({ insert }) => {
      if (typeof insert !== "string") refuse(stepId);
      return insert;
    })
    .join("");
}

// This is the only projection used for preview, public playback and copy.
// Never enumerate a frame's descendants or clone source widgets/Yjs histories.
export function buildTourSnapshot(doc, tour) {
  validateTourCommand({ action: "save", requestId: tour.tourId, tour });
  const source = doc.getMap("widgets");
  const ids = new Map();
  const widgets = [];
  function include(key, stepId) {
    if (ids.has(key)) return ids.get(key);
    const raw = source.get(key);
    if (!raw) refuse(stepId, "TOUR_TARGET_MISSING");
    if (widgetIdOfTextKey(key) !== key || raw.id !== key) refuse(stepId);
    const { type, x, y, width, height } = raw;
    if (!["frame", "sticky_note"].includes(type) || raw.layout || raw.fileId) refuse(stepId);
    if (
      ![x, y, width, height].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e8) ||
      width < 1 ||
      height < 1
    )
      refuse(stepId);
    const id = randomUUID();
    const item = { id, type, parentId: null, x, y, width, height };
    const color = raw.style?.color;
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) item.style = { color };
    if (Number.isFinite(raw.rotation) && Math.abs(raw.rotation) <= 360) item.rotation = raw.rotation;
    const text = type === "frame" ? (raw.title ?? "") : front(doc, raw, stepId);
    if (typeof text !== "string" || !text.isWellFormed() || text.includes("\0")) refuse(stepId);
    if (text.length > 16000) refuse(stepId, "TOUR_SIZE");
    if (type === "frame") item.title = text;
    else item.content = text;
    widgets.push(item);
    ids.set(key, id);
    return id;
  }

  const route = {
    schema: 1,
    tourId: randomUUID(),
    revision: randomUUID(),
    title: tour.title,
    goal: tour.goal,
    locale: tour.locale,
    order: [],
    byId: {},
  };
  for (const key of tour.order) {
    const { target, point, title, caption, seconds } = tour.byId[key];
    const stepId = randomUUID();
    let focus;
    switch (target.kind) {
      case "overview":
        focus = { kind: "overview" };
        break;
      case "widget":
        focus = { kind: "widget", widgetId: include(target.widgetId, key) };
        break;
      case "rect": {
        const { x, y, w, h } = target;
        if (![x, y, w, h].every((n) => Math.abs(n) <= 1e8) || w < 1 || h < 1) refuse(key);
        focus = { kind: "rect", x, y, w, h };
        break;
      }
      default:
        refuse(key);
    }
    route.order.push(stepId);
    route.byId[stepId] = {
      stepId,
      title,
      caption,
      seconds,
      target: focus,
      ...(point ? { point: include(point, key) } : {}),
    };
  }
  if (!widgets.length) refuse(undefined, "TOUR_EMPTY");
  const snapshot = { schema: 1, widgets, tour: route };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 512 * 1024) refuse(undefined, "TOUR_SIZE");
  return snapshot;
}
