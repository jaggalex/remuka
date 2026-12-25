import type { Camera } from "@remo/canvas";
import type { Rect, Vec2 } from "@remo/model";
import type { EdgeLayout, Size } from "./edgeLayout";

/** The edge "+" and the corner handles hang this far outside an object (ADR-365). */
const HANDLES = 34;
/** One step of the cascade, and how many steps before it starts again. */
const STEP = 24;
export const CASCADE = 6;

type Free = EdgeLayout["free"];

/** World coordinates of a canvas point: the camera names the centre of the canvas. */
const worldOf = (point: Vec2, camera: Camera, surface: Size): Vec2 => ({
  x: camera.x + (point.x - surface.width / 2) / camera.zoom,
  y: camera.y + (point.y - surface.height / 2) / camera.zoom,
});

/** The middle of the span, moved by the step, and as far inside as the object allows. */
function along(from: number, to: number, size: number, shift: number): number {
  const middle = (from + to) / 2;
  const slack = Math.max(0, (to - from - size) / 2);
  return middle + Math.max(-slack, Math.min(slack, shift));
}

/**
 * The centre of a new object that lands where the person can see all of it (ADR-366 §4).
 *
 * The layers along the edges leave a free part of the canvas; the object goes to its
 * middle, and the next ones cascade around it. One larger than the free part is centred.
 */
export function freeSpot(free: Free, surface: Size, camera: Camera, size: Size, step: number): Vec2 {
  const shift = (step - (CASCADE - 1) / 2) * STEP;
  const width = size.width * camera.zoom + 2 * HANDLES;
  const height = size.height * camera.zoom + 2 * HANDLES;
  return worldOf(
    { x: along(free.left, free.right, width, shift), y: along(free.top, free.bottom, height, shift) },
    camera,
    surface,
  );
}

/** The camera that shows the object in the free part at the same zoom; null when it already does. */
export function cameraShowing(bounds: Rect, camera: Camera, surface: Size, free: Free): Camera | null {
  const left = surface.width / 2 + (bounds.x - camera.x) * camera.zoom;
  const top = surface.height / 2 + (bounds.y - camera.y) * camera.zoom;
  if (
    left >= free.left && left + bounds.width * camera.zoom <= free.right &&
    top >= free.top && top + bounds.height * camera.zoom <= free.bottom
  ) return null;
  const middle = worldOf({ x: (free.left + free.right) / 2, y: (free.top + free.bottom) / 2 }, camera, surface);
  return {
    x: camera.x + bounds.x + bounds.width / 2 - middle.x,
    y: camera.y + bounds.y + bounds.height / 2 - middle.y,
    zoom: camera.zoom,
  };
}
