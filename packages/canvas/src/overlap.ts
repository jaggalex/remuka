import { localAxesPoint, rotatedBounds, rotatedOverlap, type Rect, type Vec2, type Widget } from "@remo/model";
import { connectorPath, pathPolyline, type StubOptions } from "./connectors";
import { kanbanWidgetForLayout, type KanbanLayout } from "./layout";
import { rectsOverlap } from "./scene";

/** A line that only reaches the edge of an object does not cover it. */
const EDGE = 1;

interface Outline {
  widget: Widget;
  /** The route of a line; null for everything that has a box. */
  line: Vec2[] | null;
  bounds: Rect;
}

/**
 * Whether two objects cover each other as painted (ADR-378).
 *
 * A turned object answers with its turned box, a kanban with the box its cards need, a line
 * with its route and not with the rectangle between its ends. The box of an ellipse counts
 * whole, as it does for a click. Outlines are worked out once per object, and most pairs
 * end at the comparison of two rectangles.
 */
export function paintedOverlap(
  widgets: readonly Widget[],
  layouts: ReadonlyMap<string, KanbanLayout>,
  stubs?: StubOptions,
): (a: Widget, b: Widget) => boolean {
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const cards = new Map([...layouts.values()].flatMap((layout) => layout.placements.map((card) => [card.cardId, card] as const)));
  const placed = (id: string): Widget | undefined => {
    const widget = byId.get(id);
    const card = cards.get(id);
    return widget && card ? { ...widget, x: card.x, y: card.y, width: card.width, height: card.height } : widget;
  };

  const outlines = new Map<string, Outline | null>();
  const outlineOf = (widget: Widget): Outline | null => {
    const known = outlines.get(widget.id);
    if (known !== undefined) return known;
    let outline: Outline | null;
    if (widget.type === "connector") {
      const path = connectorPath(widget, placed, stubs);
      const line = path ? pathPolyline(path) : [];
      outline = line.length > 1 ? { widget, line, bounds: around(line) } : null;
    } else {
      const layout = layouts.get(widget.id);
      const box = layout ? kanbanWidgetForLayout(widget, layout) : widget;
      outline = { widget: box, line: null, bounds: rotatedBounds(box) };
    }
    outlines.set(widget.id, outline);
    return outline;
  };

  return (first, second) => {
    const a = outlineOf(first);
    const b = outlineOf(second);
    if (!a || !b || !rectsOverlap(a.bounds, b.bounds)) return false;
    if (a.line && b.line) return linesCross(a.line, b.line);
    if (a.line) return lineCrossesBox(a.line, b.widget);
    if (b.line) return lineCrossesBox(b.line, a.widget);
    return rotatedOverlap(a.widget, b.widget);
  };
}

/** Never empty, so a straight horizontal line still meets the box it runs through. */
function around(points: readonly Vec2[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs) - EDGE;
  const top = Math.min(...ys) - EDGE;
  return { x: left, y: top, width: Math.max(...xs) + EDGE - left, height: Math.max(...ys) + EDGE - top };
}

function lineCrossesBox(line: readonly Vec2[], widget: Widget): boolean {
  const halfWidth = widget.width / 2 - EDGE;
  const halfHeight = widget.height / 2 - EDGE;
  if (halfWidth <= 0 || halfHeight <= 0) return false;
  const points = line.map((point) => localAxesPoint(widget, point));
  return points.some((to, index) => index > 0 && segmentEnters(points[index - 1]!, to, halfWidth, halfHeight));
}

/** Clip the segment by the four sides of a box centred on the origin; something is left. */
function segmentEnters(from: Vec2, to: Vec2, halfWidth: number, halfHeight: number): boolean {
  let start = 0;
  let end = 1;
  for (const [origin, delta, half] of [
    [from.x, to.x - from.x, halfWidth],
    [from.y, to.y - from.y, halfHeight],
  ] as const) {
    if (delta === 0) {
      if (Math.abs(origin) >= half) return false;
      continue;
    }
    const near = (-half - origin) / delta;
    const far = (half - origin) / delta;
    start = Math.max(start, Math.min(near, far));
    end = Math.min(end, Math.max(near, far));
    if (start >= end) return false;
  }
  return true;
}

const side = (a: Vec2, b: Vec2, point: Vec2) =>
  Math.sign((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x));

/** Two lines cross or run along each other; a shared end is not a crossing. */
function linesCross(first: readonly Vec2[], second: readonly Vec2[]): boolean {
  for (let i = 1; i < first.length; i += 1) {
    const [a, b] = [first[i - 1]!, first[i]!];
    for (let j = 1; j < second.length; j += 1) {
      const [c, d] = [second[j - 1]!, second[j]!];
      const [c1, d1, a1, b1] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      if (c1 * d1 < 0 && a1 * b1 < 0) return true;
      if (c1 === 0 && d1 === 0 && sharedLength(a, b, c, d) > EDGE) return true;
    }
  }
  return false;
}

/** How long two segments of one straight run together. */
function sharedLength(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return 0;
  const along = (point: Vec2) => ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length;
  return Math.min(length, Math.max(along(c), along(d))) - Math.max(0, Math.min(along(c), along(d)));
}
