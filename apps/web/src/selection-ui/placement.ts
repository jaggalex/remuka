export interface ScreenArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function areaAt(left: number, top: number, width: number, height: number): ScreenArea {
  return { left, top, right: left + width, bottom: top + height };
}

export function circleOverlapsArea(point: { x: number; y: number }, radius: number, area: ScreenArea): boolean {
  const dx = Math.max(area.left - point.x, point.x - area.right, 0);
  const dy = Math.max(area.top - point.y, point.y - area.bottom, 0);
  return Math.hypot(dx, dy) < radius;
}

export function clampPosition(start: number, length: number, low: number, high: number): number {
  return Math.min(Math.max(start, low), Math.max(low, high - length));
}

/** Air between a popup menu and every edge of the window. */
export const SCREEN_EDGE = 8;

/** Place a menu against its opener's hit area (ADR-323). */
export function placeMenu(
  anchor: ScreenArea,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  axis: "vertical" | "horizontal",
  gap = 0,
  /** Which edge of the opener a vertical menu lines up with. */
  align: "start" | "end" = "start",
): { left: number; top: number } {
  const margin = SCREEN_EDGE;
  const right = viewport.width - margin;
  const bottom = viewport.height - margin;
  const horizontal = axis === "horizontal";
  const left = horizontal
    ? (anchor.right + gap + size.width <= right ? anchor.right + gap : anchor.left - gap - size.width)
    : align === "end" ? anchor.right - size.width : anchor.left;
  const top = horizontal
    ? anchor.top - 6
    : (anchor.bottom + gap + size.height <= bottom ? anchor.bottom + gap : anchor.top - gap - size.height);
  return {
    left: clampPosition(left, size.width, margin, right),
    top: clampPosition(top, size.height, margin, bottom),
  };
}

/**
 * Place a submenu so that it covers none of the levels that led to it (ADR-358).
 *
 * `openers` are the rows that opened each level, the outermost first: their horizontal
 * extent is what has to stay readable. The panel goes beside the row that opened it, on
 * the side where the levels still to come fit as well (`levels` counts this one), so the
 * chain keeps running one way. When only the far side of the chain has room, it goes there.
 * A window too narrow for the whole chain keeps the opener's own level clear.
 */
export function placeSubmenu(
  openers: readonly ScreenArea[],
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 0,
  levels = 1,
): { left: number; top: number } {
  const opener = openers[openers.length - 1]!;
  const low = SCREEN_EDGE;
  const high = viewport.width - SCREEN_EDGE;
  const chainLeft = Math.min(...openers.map((area) => area.left));
  const chainRight = Math.max(...openers.map((area) => area.right));
  const own = gap + size.width;
  const sides = [
    { beside: opener.right >= chainRight, room: high - chainRight, left: chainRight + gap },
    { beside: opener.left <= chainLeft, room: chainLeft - low, left: chainLeft - own },
  ];
  const side =
    sides.find((entry) => entry.beside && entry.room >= own * levels) ??
    sides.find((entry) => entry.beside && entry.room >= own) ??
    sides.find((entry) => entry.room >= own);
  const left =
    side?.left ?? (opener.right + own <= high ? opener.right + gap : opener.left - own);
  return {
    left: clampPosition(left, size.width, low, high),
    top: clampPosition(opener.top - 6, size.height, SCREEN_EDGE, viewport.height - SCREEN_EDGE),
  };
}

/** How far back from the pointer the triangle starts: it forgives an unsteady hand. */
const AIM_SLACK = 8;

/**
 * Is the pointer on its way from a row to the submenu that row opened? (ADR-358)
 *
 * The way is the triangle between the last point over the row and the near edge of the
 * panel. A straight line from the row to anything in the panel stays inside it.
 */
export function aimsAt(
  from: { x: number; y: number },
  point: { x: number; y: number },
  panel: ScreenArea,
): boolean {
  const toRight = panel.left + panel.right > from.x * 2;
  const edge = toRight ? panel.left : panel.right;
  const start = from.x + (toRight ? -AIM_SLACK : AIM_SLACK);
  const share = (point.x - start) / (edge - start);
  if (!(share >= 0 && share <= 1)) return false;
  return (
    point.y >= from.y + (panel.top - from.y) * share &&
    point.y <= from.y + (panel.bottom - from.y) * share
  );
}
