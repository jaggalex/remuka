import { connectorPath, pathPolyline } from "@remo/canvas";
import { worldAxesPoint, type Rect, type Vec2, type Widget } from "@remo/model";
import type { TourAccent } from "../tourTypes";

/** A hidden endpoint cannot leave a line (or a label) behind. */
export function hiddenWithEdges(widgets: Widget[], hidden: ReadonlySet<string>) {
  if (!hidden.size) return hidden;
  const result = new Set(hidden);
  for (const w of widgets) {
    if (w.type === "connector" && ((w.start && hidden.has(w.start.item)) || (w.end && hidden.has(w.end.item)))) {
      result.add(w.id);
    }
  }
  return result;
}

function outline(w: Widget) {
  const u = w.width / 2, v = w.height / 2;
  const at = (x: number, y: number) => worldAxesPoint(w, {x: x * u, y: y * v});
  switch (w.type === "shape" ? w.shapeKind : "") {
    case "ellipse":
      return Array.from({length: 48}, (_, i) => at(Math.cos(Math.PI * i / 24), Math.sin(Math.PI * i / 24)));
    case "diamond": return [at(0,-1), at(1,0), at(0,1), at(-1,0)];
    case "triangle": return [at(0,-1), at(1,1), at(-1,1)];
    default: return [at(-1,-1), at(1,-1), at(1,1), at(-1,1)];
  }
}

function intersects(points: Vec2[], box: Rect) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return Math.min(...xs) <= box.x + box.width && Math.max(...xs) >= box.x
    && Math.min(...ys) <= box.y + box.height && Math.max(...ys) >= box.y;
}

export function accentGeometry(anchor: TourAccent["anchor"], widgets: Widget[], box: Rect, byId?: ReadonlyMap<string, Widget>) {
  if (!anchor) return null;
  if (anchor.kind === "region") {
    const x = box.x + anchor.x * box.width, y = box.y + anchor.y * box.height;
    const right = x + anchor.w * box.width, bottom = y + anchor.h * box.height;
    return {line: false, points: [{x,y},{x:right,y},{x:right,y:bottom},{x,y:bottom}]};
  }
  const read = (id:string) => byId ? byId.get(id) : widgets.find(w => w.id === id);
  const item = read(anchor.widgetId);
  if (!item) return null;
  if (item.type === "connector") {
    const path = connectorPath(item, read);
    if (!path) return null;
    const points = pathPolyline(path);
    return intersects(points, box) ? {line:true, points} : null;
  }
  const points = outline(item);
  return intersects(points, box) ? {line:false, points} : null;
}
