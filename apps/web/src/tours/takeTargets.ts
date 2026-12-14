import type { Rect, Vec2, Widget } from "@remo/model";
import { pick, pickConnector, rectFrom } from "@remo/canvas";
import type { TourAccent } from "../tourTypes";
import { accentGeometry } from "./accentGeometry";

export function regionOf(a: Vec2, b: Vec2, box: Rect): TourAccent["anchor"] {
  if (!(box.width > 0 && box.height > 0)) return null;
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  const relative = (p: Vec2) => ({ x: clamp((p.x - box.x) / box.width), y: clamp((p.y - box.y) / box.height) });
  const { x, y, width: w, height: h } = rectFrom(relative(a), relative(b));
  return w && h ? { kind: "region", x, y, w, h } : null;
}

export function takeTargets(widgets: Widget[], box?: Rect) {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  const available = (w: Widget) =>
    !w.fileId &&
    !w.layout &&
    !(w.parentId && byId.get(w.parentId)?.layout) &&
    ["frame", "text", "shape", "connector", "sticky_note"].includes(w.type) &&
    (w.type !== "connector" || !!(w.start && w.end && byId.has(w.start.item) && byId.has(w.end.item)));
  const visible = (w: Widget) => !!box && !!accentGeometry({ kind: "widget", widgetId: w.id }, widgets, box, byId);
  const hit = (p: Vec2, tolerance: number) => {
    if (!box || p.x < box.x || p.x > box.x + box.width || p.y < box.y || p.y > box.y + box.height) return null;
    const object = pick(widgets, p, () => false);
    const target =
      !object || object.type === "frame"
        ? (pickConnector(widgets, p, tolerance, (id) => byId.get(id)) ?? object)
        : object;
    // A click in the blank background of a frame is not a choice.
    return target && target.type !== "frame" && available(target) ? target : null;
  };
  const allowed = (id: string) => {
    const w = byId.get(id);
    return w && available(w) && visible(w) ? w : null;
  };
  return { byId, hit, allowed };
}

// Revealing a shape also hides attached lines. Never invalidate a previous pick.
export function canReveal(
  target: Widget,
  prior: Pick<TourAccent, "anchor" | "effect">[],
  byId: Pick<ReadonlyMap<string, Widget>, "get">,
) {
  if (target.type === "frame") return false;
  for (const { anchor, effect } of prior) {
    if (anchor?.kind !== "widget") continue;
    if (anchor.widgetId === target.id) return effect === "reveal";
    const w = byId.get(anchor.widgetId);
    if (w?.type === "connector" && (w.start?.item === target.id || w.end?.item === target.id)) return false;
  }
  return true;
}
