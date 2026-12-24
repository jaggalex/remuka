import { zoomAt, type Camera } from "@remo/canvas";
import type { Vec2 } from "@remo/model";

/** Where the fingers are together: their middle and, for two, the distance between them. */
export interface TouchSpan extends Vec2 {
  /** Zero for one finger, which moves things but cannot scale them. */
  span: number;
}

/** The first two fingers decide; a third one resting on the glass changes nothing. */
export function touchSpan(points: Iterable<Vec2>): TouchSpan | null {
  const [first, second] = points;
  if (!first) return null;
  if (!second) return { x: first.x, y: first.y, span: 0 };
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    span: Math.hypot(first.x - second.x, first.y - second.y),
  };
}

/** How much two fingers grew the picture between two moments; 1 when they cannot say. */
export function spanFactor(before: TouchSpan, after: TouchSpan): number {
  return before.span && after.span ? after.span / before.span : 1;
}

/** Slide the view by a distance on the screen, as if the board stuck to the finger. */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom };
}

/** One step of a touch gesture: the point between the fingers stays between them. */
export function cameraStep(camera: Camera, rect: DOMRect, before: TouchSpan, after: TouchSpan): Camera {
  const zoomed = zoomAt(
    camera,
    { x: 0, y: 0, width: rect.width, height: rect.height },
    { x: before.x - rect.left, y: before.y - rect.top },
    spanFactor(before, after),
  );
  return panBy(zoomed, after.x - before.x, after.y - before.y);
}
