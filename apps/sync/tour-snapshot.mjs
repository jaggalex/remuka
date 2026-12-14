import { validFrontVisual } from "@remo/model/front-visual";
import { randomUUID } from "node:crypto";
import { widgetIdOfTextKey } from "./answer-keys.mjs";
import { CommandError } from "./command-error.mjs";
import { validateTourCommand } from "./tour-validation.mjs";
import { extent, overlaps } from "./tour-review.mjs";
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
// Only step targets can opt into direct children. Never clone raw widgets or Yjs histories.
export function buildTourSnapshot(doc, tour, { includeFrameContents = false, review } = {}) {

  validateTourCommand({ action: "save", requestId: tour.tourId, tour });
  const source = doc.getMap("widgets");
  const ids = new Map();
  const widgets = [];
  const frames = new Map();
  const children = new Map();
  const maxSize = 512 * 1024;
  let size = 0;
  function append(item) {
    size += Buffer.byteLength(JSON.stringify(item));
    if (size > maxSize) refuse(undefined, "TOUR_SIZE");
    widgets.push(item);
  }
  function include(key, stepId, parentId = null) {
    if (ids.has(key)) return ids.get(key);
    const raw = source.get(key);
    if (!raw) refuse(stepId, "TOUR_TARGET_MISSING");
    if (typeof key !== "string" || widgetIdOfTextKey(key) !== key || raw.id !== key) refuse(stepId);
    const { type, x, y, width, height } = raw;
    if ((!parentId && !["frame", "sticky_note"].includes(type)) || raw.layout || raw.fileId) refuse(stepId);
    if (
      ![x, y, width, height].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e8) ||
      width < 1 ||
      height < 1
    )
      refuse(stepId);
    const id = randomUUID();
    const item = { id, type, parentId, x, y, width, height };
    if (type === "sticky_note" && raw.frontVisual !== undefined) {
      if (!validFrontVisual(raw.frontVisual)) refuse(stepId, "TOUR_VISUAL_UNSUPPORTED");
      item.frontVisual = raw.frontVisual;
    }
    const color = raw.style?.color;
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) item.style = { color };
    if (
      type === "shape" &&
      ["rectangle", "round_rectangle", "triangle", "diamond", "ellipse"].includes(raw.shapeKind)
    ) {
      item.shapeKind = raw.shapeKind;
    }
    if (type === "text" || type === "shape" || item.frontVisual) {
      const style = raw.style ?? {};
      if (item.frontVisual && ["S", "M", "L"].includes(style.stickySize))
        (item.style ??= {}).stickySize = style.stickySize;
      const colors = item.frontVisual ? ["fillColor", "textColor"] : ["fillColor", "strokeColor", "textColor"];
      for (const field of colors) {
        const value = style[field];
        if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) (item.style ??= {})[field] = value;
      }
      if (Number.isFinite(style.fontSize) && style.fontSize > 0 && style.fontSize <= 512)
        (item.style ??= {}).fontSize = style.fontSize;
      if (["left", "center", "right"].includes(style.textAlign))
        (item.style ??= {}).textAlign = style.textAlign;
      if (["top", "middle", "bottom"].includes(style.textVAlign))
        (item.style ??= {}).textVAlign = style.textVAlign;
    }
    if (Number.isFinite(raw.rotation) && Math.abs(raw.rotation) <= 360) item.rotation = raw.rotation;
    const text = type === "frame" ? (raw.title ?? "") : front(doc, raw, stepId);
    if (typeof text !== "string" || !text.isWellFormed() || text.includes("\0")) refuse(stepId);
    if (text.length > 16000) refuse(stepId, "TOUR_SIZE");
    if (type === "frame") item.title = text;
    else item.content = text;
    append(item);
    if (parentId) children.set(key, item);
    ids.set(key, id);
    return id;
  }

  const route = {
    schema: tour.schema,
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
        if (source.get(target.widgetId).type === "frame") frames.set(target.widgetId, key);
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
      ...(tour.schema === 1 ? { seconds } : {}),
      target: focus,
      ...(point ? { point: include(point, key) } : {}),
    };
  }
  if (includeFrameContents && frames.size) {
    // Membership is explicit. A note hovering above a slide stays private.
    const omitted = () => {
      if (review) review.omitted++;
    };
    for (const [key, raw] of source) {
      if (!frames.has(raw?.parentId) || raw.type === "connector") continue;
      if (!["sticky_note", "text", "shape"].includes(raw.type) || raw.fileId || raw.layout) {
        if (!ids.has(key)) omitted();
        continue;
      }
      const parentId = ids.get(raw.parentId);
      if (ids.has(key)) {
        const item = widgets.find((w) => w.id === ids.get(key));
        item.parentId = parentId;
        children.set(key, item);
      } else include(key, frames.get(raw.parentId), parentId);
    }
    // Edges must never pull another endpoint into a release.
    for (const [key, raw] of source) {
      if (raw?.type !== "connector") continue;
      const a = children.get(raw.start?.item);
      const b = children.get(raw.end?.item);
      if (!a || !b || a.parentId !== b.parentId || (raw.parentId && ids.get(raw.parentId) !== a.parentId)) {
        if (frames.has(raw.parentId)) omitted();
        continue;
      }
      const frameKey = source.get(raw.start.item).parentId;
      if (typeof key !== "string" || raw.id !== key || widgetIdOfTextKey(key) !== key || raw.fileId || raw.layout)
        refuse(frames.get(frameKey));
      const endpoint = (item, side) =>
        ["left", "right", "top", "bottom"].includes(side) ? { item: item.id, side } : { item: item.id };
      const edge = {
        id: randomUUID(),
        type: "connector",
        parentId: a.parentId,
        x: a.x,
        y: a.y,
        width: 1,
        height: 1,
        start: endpoint(a, raw.start.side),
        end: endpoint(b, raw.end.side),
      };
      if (["none", "start", "end", "both"].includes(raw.arrow)) edge.arrow = raw.arrow;
      if (["straight", "elbow", "curved"].includes(raw.routing)) edge.routing = raw.routing;
      // Unparented links supply geometry only. Their captions are not part of the frame.
      if (raw.parentId) {
        const label = front(doc, raw, frames.get(frameKey));
        if (label.length > 16000 || !label.isWellFormed() || label.includes("\0"))
          refuse(frames.get(frameKey));
        edge.content = label;
      }
      append(edge);
      ids.set(key, edge.id);
    }
    widgets.sort((a, b) => Number(Boolean(a.parentId)) - Number(Boolean(b.parentId)));
  }
  if (!widgets.length) refuse(undefined, "TOUR_EMPTY");
  if (tour.schema === 2) {
    projectTiming(tour, route, ids, new Map(widgets.map(item => [item.id, item])));
    validateTourCommand({ action: "save", requestId: route.tourId, tour: route });
  }
  const snapshot = { schema: widgets.some(w => w.frontVisual) ? 2 : tour.schema, widgets, tour: route };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > maxSize) refuse(undefined, "TOUR_SIZE");
  return snapshot;
}

// Timing may refer to the completed projection, never add to it.
function projectTiming(source, route, ids, widgets) {
  for (const [index, key] of source.order.entries()) {
    const original = source.byId[key];
    const step = route.byId[route.order[index]];
    const target = step.target;
    const box = target.kind === "widget" ? extent(widgets.get(target.widgetId), widgets)
      : target.kind === "rect" ? { left: target.x, top: target.y, right: target.x + target.w, bottom: target.y + target.h }
      : null;
    const links = new Map();
    const fail = () => refuse(key, "TOUR_PUBLIC_ACCENT");
    step.durationMs = original.durationMs;
    step.accents = original.accents.map(({ id, effect, startMs, endMs, anchor }) => {
      if (!anchor) fail();
      let mapped;
      if (anchor.kind === "widget") {
        const widgetId = ids.get(anchor.widgetId);
        const rect = extent(widgets.get(widgetId), widgets);
        if (!rect || (box && !overlaps(box, rect))) fail();
        mapped = { kind: "widget", widgetId };
      } else {
        if (!box) fail();
        const { x, y, w, h } = anchor;
        const dx = box.right - box.left;
        const dy = box.bottom - box.top;
        const area = { left: box.left + x * dx, top: box.top + y * dy,
          right: box.left + (x + w) * dx, bottom: box.top + (y + h) * dy };
        const visible = [...widgets.values()].some(item => {
          if (item.id === target.widgetId) return false;
          const rect = extent(item, widgets);
          return rect && overlaps(area, rect);
        });
        if (!visible) fail();
        mapped = { kind: "region", x, y, w, h };
      }
      const fresh = randomUUID();
      links.set(id, fresh);
      return { id: fresh, effect, startMs, endMs, anchor: mapped };
    });
    step.captions = original.captions.map(({ text, startMs, endMs, linkedAccentId }) => ({
      id: randomUUID(), text, startMs, endMs,
      ...(linkedAccentId ? { linkedAccentId: links.get(linkedAccentId) } : {}),
    }));
  }
}
