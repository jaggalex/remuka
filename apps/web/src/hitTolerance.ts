import type { KanbanLayout } from "@remo/canvas";
import { layerKey, pick, pickConnector, placementAt } from "@remo/canvas";
import { localAxesPoint, type Vec2, type Widget } from "@remo/model";

/**
 * How far from a control a press still belongs to it, in screen pixels (ADR-365).
 *
 * One table for every control of the board. The column is chosen by the pointer of the
 * event, not by a media query: on a screen that has both, the mouse stays exact and the
 * finger gets its 44 px target.
 */
const TOLERANCE = {
  /** A connector's line, from its axis. */
  line: { mouse: 8, pen: 12, touch: 22 },
  /** A line's label, from the edge of its chip. */
  label: { mouse: 0, pen: 12, touch: 22 },
  /** The ends, the bend and the waypoints of the selected line. */
  lineHandle: { mouse: 12, pen: 16, touch: 22 },
  /** A resize corner of the selection. */
  corner: { mouse: 10, pen: 14, touch: 22 },
  /** The round rotation handle. */
  rotate: { mouse: 12, pen: 16, touch: 22 },
  /** A connector point outside an object that has no edge "+". */
  port: { mouse: 14, pen: 16, touch: 22 },
  /** A boundary of a table column or row, to each side of it. */
  axis: { mouse: 4, pen: 8, touch: 22 },
} as const;

export type HitZone = keyof typeof TOLERANCE;

/** An unknown pointer (automation sends an empty type) is as exact as a mouse. */
export function hitTolerance(zone: HitZone, pointerType: string): number {
  const row = TOLERANCE[zone];
  return pointerType === "touch" ? row.touch : pointerType === "pen" ? row.pen : row.mouse;
}

/** The painted radius of an active connector point. */
export const PORT_DOT = 6.5;

/**
 * How far from a connector point a press still starts a line (ADR-365 §4).
 *
 * The point stands outside its object. A finger or a pen on the object means the object: on
 * a text 24 px high the points above and below are 21 px from the middle, and nothing would
 * be left to move it by. Next to another object only the painted dot answers.
 */
export function portReach(under: string | undefined, source: string, pointerType: string, tap: boolean): number {
  const exact = hitTolerance("port", "mouse");
  const reach = hitTolerance("port", pointerType);
  if (under === undefined) return tap ? exact : reach;
  if (under !== source) return PORT_DOT;
  return reach > exact ? 0 : exact;
}

let last = "mouse";

/** The pointer of the latest press on the board. */
export function notePointer(pointerType: string): void {
  last = pointerType;
}

/** For the events that do not name their pointer: a double click, a menu request. */
export function lastPointer(): string {
  return last;
}

/** Two finger targets side by side: a smaller object has to share itself with its controls. */
const ROOMY = 88;

/** Whether an object is too small on the screen to be taken beside its own controls. */
const isSmall = (widget: Widget, zoom: number) => Math.min(widget.width, widget.height) * zoom < ROOMY;

/**
 * The middle of a small object belongs to the object (ADR-365 §2).
 *
 * The part of a zone that exists only for a finger or a pen stops at the inner half of an
 * object under 88 px, the control's own or a neighbour's. Otherwise the four corners of a
 * 30 px note would leave nothing to move it by.
 */
export function middleOfSmall(widget: Widget, world: Vec2, zoom: number): boolean {
  if (!isSmall(widget, zoom)) return false;
  const local = localAxesPoint(widget, world);
  return Math.abs(local.x) <= widget.width / 4 && Math.abs(local.y) <= widget.height / 4;
}

export interface Board {
  widgets: Widget[];
  layouts: Map<string, KanbanLayout>;
  isCardOfKanban: (widget: Widget) => boolean;
  widgetById: (id: string) => Widget | undefined;
}

/**
 * The object a press at this point would take, a kanban's card included.
 *
 * Whatever holds a selected object — its section, its kanban — is the ground it stands on,
 * not a thing beside it, and does not count.
 */
export function bodyAt(board: Board, world: Vec2, selected: readonly string[]): Widget | null {
  const hit = pick(board.widgets, world, board.isCardOfKanban);
  if (!hit) return null;
  const layout = board.layouts.get(hit.id);
  const card = layout && placementAt(layout, world);
  const found = card ? board.widgetById(card.cardId) : hit;
  if (!found) return null;
  for (const id of selected) {
    let parent = board.widgetById(id)?.parentId;
    for (let depth = 0; parent && depth < 32; depth += 1) {
      if (parent === found.id) return null;
      parent = board.widgetById(parent)?.parentId;
    }
  }
  return found;
}

/** What `lineUnder` reads of the gesture machine. */
export interface LineBoard extends Board {
  camera: { zoom: number };
  readOnly?: boolean;
  settings: { connectors: { stubMax: number; stubRatio: number } };
  connectorLabelAt: (world: Vec2, reach?: number) => string | null;
}

/** Whether a line is painted over the object at the point, its label included. */
export const isOver = (line: Widget, hit: Widget | null): boolean => !hit || layerKey(line) > layerKey(hit);

/** The connector whose label an editor sees and can pull at this point (ADR-372 §4). */
export function labelUnder(board: LineBoard, world: Vec2, hit: Widget | null): Widget | null {
  const line = board.readOnly ? undefined : board.widgetById(board.connectorLabelAt(world) ?? "");
  return line && isOver(line, hit) ? line : null;
}

/**
 * The connector that answers at this point, for the left and the right button alike
 * (ADR-372). `hit` is the object there; a line painted under it gives way.
 *
 * An editor takes a label that shows first, because it can be pulled on its own.
 */
export function lineUnder(board: LineBoard, world: Vec2, pointerType: string, hit: Widget | null): Widget | null {
  const labelled = (reach: number) => board.widgetById(board.connectorLabelAt(world, reach) ?? "");
  return labelUnder(board, world, hit) ?? lineAt(board, world, board.camera.zoom, pointerType, hit, {
    max: board.settings.connectors.stubMax,
    ratio: board.settings.connectors.stubRatio,
  }, labelled);
}

/**
 * The connector a press at this point selects.
 *
 * Within the mouse's distance the painted order decides, as it always did. Beyond it a line
 * is taken only over bare canvas or a roomy section: it never takes a touch away from the
 * object under the finger (ADR-365 §3).
 */
export function lineAt(
  board: Board,
  world: Vec2,
  zoom: number,
  pointerType: string,
  hit: Widget | null,
  stubs: { max?: number; ratio?: number },
  /** The connector whose label is within reach, when the line itself is not. */
  label?: (reach: number) => Widget | null | undefined,
): Widget | null {
  const above = (line: Widget | null | undefined) => (line && isOver(line, hit) ? line : null);
  const exact = hitTolerance("line", "mouse");
  const reach = hitTolerance("line", pointerType);
  const near = pickConnector(board.widgets, world, exact / zoom, board.widgetById, stubs);
  if (near || reach <= exact) return above(near);
  if (hit && (hit.type !== "frame" || isSmall(hit, zoom))) return null;
  return above(
    pickConnector(board.widgets, world, reach / zoom, board.widgetById, stubs) ??
      label?.(hitTolerance("label", pointerType) / zoom),
  );
}
