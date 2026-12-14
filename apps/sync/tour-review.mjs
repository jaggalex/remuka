import { createHash } from "node:crypto";
import { canonicalJson } from "./ai-log.mjs";
import { CommandError } from "./command-error.mjs";
import { Y } from "./y.mjs";

// A review is a reminder for the author. It never determines who can
// see a widget or whether a publication may be issued.
const digest = (value) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const text = (v) => typeof v === "string" ? v.normalize("NFC").replace(/\r\n?/g, "\n") : "";
const repair = { status: "repair" };
const manual = { status: "manual" };
const accentTypes = new Set(["sticky_note", "text", "shape", "frame", "connector"]);

function bounds(w) {
  if (!w || ![w.x, w.y, w.width, w.height].every(Number.isFinite) || w.width <= 0 || w.height <= 0) return null;
  const angle = Number.isFinite(w.rotation) ? w.rotation * Math.PI / 180 : 0;
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const dx = (w.width * c + w.height * s) / 2;
  const dy = (w.height * c + w.width * s) / 2;
  return { left: w.x - dx, right: w.x + dx, top: w.y - dy, bottom: w.y + dy };
}

export function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

// A connector's stored rectangle can be a placeholder. Use its endpoints.
export function extent(widget, widgets) {
  if (widget?.type !== "connector") return bounds(widget);
  const a = bounds(widgets.get(widget.start?.item));
  const b = bounds(widgets.get(widget.end?.item));
  if (!a || !b) return null;
  return {
    left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
  };
}

export function reviewDependencies(doc) {
  const widgets = doc.getMap("widgets");
  const texts = doc.getMap("texts");
  const hashes = new Map();
  const cells = new Map();
  let indexed = false;
  let regionBudget = 250_000;

  function front(id) {
    if (hashes.has(id)) return hashes.get(id);
    const w = widgets.get(id);
    if (!w) return null;
    const label = texts.get(id);
    const hash = digest({
      id, type: text(w.type), parent: text(w.parentId), parentType: text(widgets.get(w.parentId)?.type),
      title: text(w.title), name: text(w.name), content: text(label instanceof Y.Text ? label.toString() : w.content),
      shape: text(w.shapeKind), fill: text(w.style?.fillColor), stroke: text(w.style?.strokeColor),
      visual: [text(w.frontVisual?.kind), text(w.frontVisual?.key), text(w.frontVisual?.value)],
    });
    hashes.set(id, hash);
    return hash;
  }

  function describe(id) {
    const w = widgets.get(id);
    if (!w || w.id !== id || !/^[a-z_]{1,32}$/.test(text(w.type))) return repair;
    if (w.type !== "connector") return { kind: w.type, hash: front(id) };
    const a = front(w.start?.item);
    const b = front(w.end?.item);
    if (!a || !b) return repair;
    return { kind: w.type, hash: digest([front(id), a, b, text(w.arrow) || "none"]) };
  }

  function cell(target) {
    const { frameId, rowId, columnId } = target;
    const w = widgets.get(frameId);
    const table = w?.layout;
    if (w?.type !== "frame" || table?.kind !== "table" || table.active === false) return repair;
    const row = Array.isArray(table.rows) && table.rows.find(r => r?.id === rowId);
    const column = Array.isArray(table.columns) && table.columns.find(c => c?.id === columnId);
    if (!row || !column) return repair;
    if (!indexed) {
      for (const [id, item] of widgets) {
        if (!item?.cell) continue;
        const key = JSON.stringify([item.parentId, item.cell.rowId, item.cell.columnId]);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(id);
      }
      indexed = true;
    }
    const ids = cells.get(JSON.stringify([frameId, rowId, columnId])) ?? [];
    if (ids.length > 200) return manual;
    return { kind: "cell", hash: digest([front(frameId), rowId, columnId, text(row.title), text(column.title), ids.sort().map(front)]) };
  }

  function region(target, box, region) {
    const frame = target.kind === "widget" ? widgets.get(target.widgetId) : null;
    if (target.kind !== "rect" && (frame?.type !== "frame" || frame.layout || frame.rotation)) return repair;
    if (!box) return manual;
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const left = box.left + region.x * width;
    const top = box.top + region.y * height;
    const area = { left, top, right: left + region.w * width, bottom: top + region.h * height };
    const members = [];
    // Limit work even for a route consisting entirely of sparse regions.
    if (widgets.size > regionBudget) return manual;
    regionBudget -= widgets.size;
    for (const [id, item] of widgets) {
      if (id === target.widgetId) continue;
      const rect = extent(item, widgets);
      if (!rect) return manual;
      if (!overlaps(area, rect)) continue;
      if (members.length >= 200) return manual;
      members.push(digest([
        describe(id).hash,
        Math.round(100 * (Math.max(rect.left, left) - left) / width), Math.round(100 * (Math.max(rect.top, top) - top) / height),
        Math.round(100 * (Math.min(rect.right, area.right) - left) / width), Math.round(100 * (Math.min(rect.bottom, area.bottom) - top) / height),
      ]));
    }
    return { kind: "region", hash: digest([region, members.sort()]) };
  }

  function stepBox(target) {
    if (target.kind === "widget") return extent(widgets.get(target.widgetId), widgets);
    if (target.kind === "rect") return {
      left: target.x, top: target.y, right: target.x + target.w, bottom: target.y + target.h,
    };
    return null;
  }

  function focus(id, box, accent) {
    const item = widgets.get(id);
    if (accent && (!accentTypes.has(item?.type) || item.fileId || item.layout || widgets.get(item.parentId)?.layout)) return repair;
    const result = describe(id);
    if (!box || result.status) return result;
    const rect = extent(item, widgets);
    if (!rect) return manual;
    return overlaps(rect, box) ? result : repair;
  }

  return { stepBox, cell, focus, region, describe };
}

function conflict(entry) {
  throw Object.assign(new CommandError("TOUR_CONFLICT", "review the current target", 409), entry);
}

// On reads only issues leave the server. On writes persist the returned basis
// alongside this tour. It contains no display text or historical widgets.
export function reviewTour(doc, tour, previousBasis = {}, reviewed = [], deps = reviewDependencies(doc)) {
  const basis = {};
  const issues = [];
  const confirmations = new Map(reviewed.map(({ key, digest }) => [key, digest]));
  if (confirmations.size !== reviewed.length) conflict();
  for (const stepId of tour.order) {
    const { target, point, accents } = tour.byId[stepId];
    const box = deps.stepBox(target);
    function compare(role, result, accentId) {
      const key = stepId + ":" + role;
      const ids = accentId ? { stepId, accentId } : { stepId };
      const old = previousBasis?.[key];
      const hash = result.hash ?? digest([key, result.status]);
      const current = "v1:" + result.kind + ":" + hash;
      let status = result.status;
      if (!status && old && old !== current) {
        status = old.startsWith("v1:" + result.kind + ":") ? "changed" : "repair";
      }
      if (confirmations.has(key)) {
        if (status === "repair" || confirmations.get(key) !== hash) conflict(ids);
        confirmations.delete(key);
        if (status === "changed") status = undefined;
      }
      if (status) issues.push({ ...ids, key, digest: hash, status });
      if (!status) basis[key] = current;
      else if (old) basis[key] = old;
    }
    if (target.kind === "widget") compare("target", deps.describe(target.widgetId));
    if (target.kind === "cell") compare("target", deps.cell(target));
    if (point) compare("point", deps.focus(point, box, false));
    for (const { id, anchor } of accents ?? []) {
      const result = !anchor ? repair : anchor.kind === "region"
        ? deps.region(target, box, anchor) : deps.focus(anchor.widgetId, box, true);
      compare(id, result, id);
    }
  }
  if (confirmations.size) conflict();
  return { basis, issues };
}
