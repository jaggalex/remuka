import type { Vec2, Widget } from "@remo/model";
import { connectorPath, distanceToPath, pathPolyline } from "./connectors";
import {
  breakLayerTie,
  compareLayers,
  nestingDepth,
  rotatedBounds,
  rotatedContains,
  rotatedOverlapsRect,
} from "@remo/model";
import { spatialIndex } from "./spatial";

/**
 * Whether the point is on the painted object.
 *
 * A turned object is tested in its own axes: un-rotate the point about its centre and
 * use the same box test as before (ADR-271, T18). The corner of the axis-aligned
 * rectangle is empty board and must not take a click.
 */
export function containsPoint(widget: Widget, point: Vec2): boolean {
  return rotatedContains(widget, point);
}

/** Whether a marquee touches the painted outline, not its described rectangle. */
export function intersectsRect(
  widget: Widget,
  rect: { x: number; y: number; width: number; height: number },
): boolean {
  return rotatedOverlapsRect(widget, rect);
}

/**
 * Topmost widget under the cursor.
 *
 * "Topmost" follows *paint* order, not insertion order: a sticky dropped on top of a
 * kanban is drawn above it and must therefore be picked before it, and an object the
 * person brought to the front (its own layer) is picked before everything below it. Cards inside a
 * kanban are skipped — the kanban is a single object and card placement is derived
 * (ADR-006). Connectors are skipped as well: their stored box is the bounding box of
 * the two ends, so it would swallow every click in a large empty rectangle. A
 * connector is picked by its line instead — see `pickConnector`.
 */
export function pick(
  widgets: Widget[],
  point: Vec2,
  isHandledElsewhere: (widget: Widget) => boolean,
): Widget | null {
  let best: Widget | null = null;

  let bestDepth = -1;
  let depth: Map<string, number> | null = null;

  // The grid returns candidates in document order, but "topmost" is layer rank, so the
  // loop is unchanged: only the set of widgets to check is smaller.
  for (const widget of spatialIndex(widgets).queryPoint(point)) {
    if (widget.type === "connector") continue;
    if (isHandledElsewhere(widget)) continue;
    if (!containsPoint(widget, point)) continue;
    const rank = best ? compareLayers(widget, best) : 1;
    if (rank > 0) {
      best = widget;
      bestDepth = -1;
    } else if (rank === 0) {
      // A tie goes to the deeper object, as in paint order: a nested section is picked
      // inside its parent (ADR-242). Depth is computed only when a tie needs it.
      depth ??= nestingDepth(widgets);
      const mine = depth.get(widget.id) ?? 0;
      if (bestDepth < 0 && best) bestDepth = depth.get(best.id) ?? 0;
      if (mine > bestDepth || (mine === bestDepth && (!best || breakLayerTie(widget, best) >= 0))) {
        best = widget;
        bestDepth = mine;
      }
    }
  }
  return best;
}

/**
 * Connector whose line passes within `tolerance` world units of the point.
 *
 * A line is one pixel wide, so a bounding-box test would be either unusable (a
 * diagonal connector's box is most of the board) or impossible to hit (the box of
 * a horizontal line has zero height). Distance to the segment is the honest test,
 * and it is what makes a connector selectable — and therefore deletable.
 */
export function pickConnector(
  widgets: Widget[],
  point: Vec2,
  tolerance: number,
  resolve: (id: string) => Widget | undefined,
  stubOptions?: { max?: number; ratio?: number },
): Widget | null {
  let best: Widget | null = null;
  let bestDistance = Infinity;

  for (const widget of widgets) {
    if (widget.type !== "connector") continue;
    const path = connectorPath(widget, resolve, stubOptions);
    if (!path) continue;
    const distance = distanceToPath(point, pathPolyline(path));
    const above = best && (compareLayers(widget, best) || breakLayerTie(widget, best)) > 0;
    if (distance <= tolerance && (distance < bestDistance || (distance === bestDistance && above))) {
      best = widget;
      bestDistance = distance;
    }
  }
  return best;
}

type Box = { x: number; y: number; width: number; height: number };

function holdsBox(rect: Box, box: Box): boolean {
  return (
    box.x >= rect.x &&
    box.y >= rect.y &&
    box.x + box.width <= rect.x + rect.width &&
    box.y + box.height <= rect.y + rect.height
  );
}

/**
 * Widgets touched by a marquee. A frame is a container, so touching it says nothing: it
 * counts only when the marquee holds its whole outline (ADR-379). Kanban cards are
 * skipped because the widget itself is the object. Connectors are skipped too: their box is
 * the bounding rectangle of both ends and would be selected by almost any marquee that
 * crosses the gap between two objects.
 */
export function pickInRect(
  widgets: Widget[],
  rect: { x: number; y: number; width: number; height: number },
  isHandledElsewhere: (widget: Widget) => boolean,
): Widget[] {
  return spatialIndex(widgets).query(rect).filter((widget) => {
    if (widget.type === "connector") return false;
    if (isHandledElsewhere(widget)) return false;
    if (widget.type === "frame") return holdsBox(rect, rotatedBounds(widget));
    return intersectsRect(widget, rect);
  });
}

/** Normalise two corners into a positive-size rectangle. */
export function rectFrom(
  a: Vec2,
  b: Vec2,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}
