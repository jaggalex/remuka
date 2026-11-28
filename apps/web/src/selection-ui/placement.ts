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

/** Place a menu against its opener's hit area (ADR-323). */
export function placeMenu(
  anchor: ScreenArea,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  axis: "vertical" | "horizontal",
  gap = 0,
): { left: number; top: number } {
  const margin = 8;
  const right = viewport.width - margin;
  const bottom = viewport.height - margin;
  const horizontal = axis === "horizontal";
  const left = horizontal
    ? (anchor.right + gap + size.width <= right ? anchor.right + gap : anchor.left - gap - size.width)
    : anchor.left;
  const top = horizontal
    ? anchor.top - 6
    : (anchor.bottom + gap + size.height <= bottom ? anchor.bottom + gap : anchor.top - gap - size.height);
  return {
    left: clampPosition(left, size.width, margin, right),
    top: clampPosition(top, size.height, margin, bottom),
  };
}
