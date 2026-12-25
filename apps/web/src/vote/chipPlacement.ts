import {
  connectorPath,
  labelPoint,
  spatialIndex,
  type Camera,
  type StubOptions,
} from "@remo/canvas";
import { rotatedBounds, type Widget } from "@remo/model";

/**
 * Where the vote counter sits on its object, and which form it takes (ADR-119.3, ADR-366 §5).
 *
 * The chip belongs to the object, not to the camera: it is pinned inside the object's
 * bottom-right corner by the same 8 px for every object and every zoom level, and the
 * object itself is never moved to make room. It never leaves the visible part of its
 * object: when the corner is taken by a connector's label, a neighbour, a comment pin or a
 * panel, it looks along the object's bottom edge and then up; when a form does not fit, it
 * takes a smaller one, and an object too small even for a number shows none.
 *
 * Pure geometry on purpose: the forms have fixed sizes, so nothing is measured per chip and
 * a change of form cannot change the answer that chose it.
 */

/** A rectangle in screen pixels, the way `getBoundingClientRect` reports it. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Gap between the chip and the object's own corner; a small object gives it up first. */
export const CHIP_INSET = 8;

/** Gap kept between the chip and the canvas edge, so a chip there stays clickable. */
export const CHIP_VIEWPORT_MARGIN = 8;

/**
 * The smallest object, on screen, that still has room for the full counter with its
 * buttons (ADR-235): the 32 px counter takes at most half its height.
 */
export const FULL_CHIP_MIN = { width: 128, height: 64 } as const;

/**
 * `full` — number, words, both buttons; `compact` — number and one button; `mini` — the
 * same under a finger, drawn small with a target that covers the whole counter; `count` —
 * the number alone.
 */
export type ChipForm = "full" | "compact" | "mini" | "count";

/** One form: its largest size in any state, and the object it needs. */
export interface ChipShape {
  form: ChipForm;
  width: number;
  height: number;
  least: { width: number; height: number };
}

/** Caption glyphs are 12 px; this is their widest average, so a word never sticks out. */
const CAPTION_GLYPH = 6.6;
const DIGIT = 8.5;

/**
 * The forms a counter may take, largest first. A form is as wide as its widest state, so
 * giving or taking a vote never changes the form under the pointer.
 */
export function chipShapes({ votes, running, touch, caption }: {
  votes: number;
  running: boolean;
  touch: boolean;
  /** The longest word the full form may carry in this language. */
  caption: string;
}): ChipShape[] {
  const count = Math.max(16, Math.ceil(String(votes).length * DIGIT));
  const words = Math.ceil(caption.length * CAPTION_GLYPH);
  const small = { form: "count" as const, width: count + 4, height: 20 };
  const fit = (shape: Omit<ChipShape, "least">): ChipShape => ({ ...shape, least: shape });
  if (!running) {
    const width = count + words + 28;
    const height = touch ? 44 : 32;
    return [
      { form: "full", width, height, least: { width: width + 2 * CHIP_INSET, height: 2 * height } },
      fit({ form: "compact", width: count + 16, height: 24 }),
      fit(small),
    ];
  }
  const button = touch ? 44 : 28;
  const width = count + words + 2 * button + 24;
  const height = touch ? 44 : 32;
  const full: ChipShape = {
    form: "full", width, height,
    least: { width: Math.max(FULL_CHIP_MIN.width, width + 2 * CHIP_INSET), height: 2 * height },
  };
  return touch
    ? [full, fit({ form: "compact", width: count + 52, height: 44 }), fit({ form: "mini", width: count + 32, height: 24 }), fit(small)]
    : [full, fit({ form: "compact", width: count + 32, height: 24 }), fit(small)];
}

export interface PlacedChip {
  form: ChipForm;
  /** The chip's right and bottom edges: it grows to the left when its number does. */
  right: number;
  bottom: number;
  /** Free height of the object above the chip, for a finger's target. */
  above: number;
}

/** How far the chip moves per attempt when something covers its corner. */
const SLIDE_STEP = 8;
/** At most this many rows are tried, however tall the object is on the screen. */
const ROWS = 12;
const ROUNDING = 0.01;

/** Longest label the painter draws before it truncates (`fitOneLine` in render.ts). */
const LABEL_MAX_WIDTH = 260;

/** A free place for one form inside the visible part of the object: along the bottom, then up. */
function findPlace(
  object: Box,
  area: Box,
  shape: ChipShape,
  taken: readonly Box[],
): Omit<PlacedChip, "form"> | null {
  if (object.width < shape.least.width || object.height < shape.least.height) return null;
  // The number alone stands closer to the edge: beside a pin on a small object every pixel counts.
  const inset = shape.form === "count" ? CHIP_INSET / 2 : CHIP_INSET;
  const insetX = Math.min(inset, (object.width - shape.width) / 2);
  const insetY = Math.min(inset, (object.height - shape.height) / 2);
  const left = Math.max(object.x + insetX, area.x);
  const top = Math.max(object.y + insetY, area.y);
  const lastX = Math.min(object.x + object.width - insetX, area.x + area.width) - shape.width;
  const lastY = Math.min(object.y + object.height - insetY, area.y + area.height) - shape.height;
  // A form that fits exactly may miss by a rounding error of the zoom.
  if (lastX < left - ROUNDING || lastY < top - ROUNDING) return null;
  const rowStep = Math.max(SLIDE_STEP, (lastY - top) / ROWS);
  for (let y = lastY; y >= top - ROUNDING; y -= rowStep) {
    for (let x = lastX; x >= left - ROUNDING; ) {
      const rect = { x, y, width: shape.width, height: shape.height };
      const hit = taken.find((box) => intersects(rect, box));
      if (!hit) return { right: x + shape.width, bottom: y + shape.height, above: Math.max(0, y - top) };
      // Straight past the obstacle, never less than one step.
      x = Math.min(x - SLIDE_STEP, hit.x - shape.width);
    }
  }
  return null;
}

export function placeChip({ object, area, shapes, blocked, covered }: {
  /** The object's box on screen. */
  object: Box;
  /** The part of the canvas a counter may use: without the rail and the very edges. */
  area: Box;
  shapes: readonly ChipShape[];
  /** Comment pins and panels: a chip under one cannot be used, over one it hides it. */
  blocked: readonly Box[];
  /** Neighbours and connector labels: the chip keeps clear of them while it can. */
  covered: readonly Box[];
}): PlacedChip | null {
  const near = (box: Box) => intersects(box, object);
  const hard = blocked.filter(near);
  const all = [...hard, ...covered.filter(near)];
  for (const taken of all.length > hard.length ? [all, hard] : [hard]) {
    for (const shape of shapes) {
      const place = findPlace(object, area, shape, taken);
      if (place) return { form: shape.form, ...place };
    }
  }
  return null;
}

/** True when the two rectangles share any area; touching edges do not count. */
export function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** A world-space box, projected the way the painters do it. */
export function screenBox(
  box: Box,
  camera: Camera,
  viewport: { width: number; height: number },
): Box {
  return {
    x: (box.x - camera.x) * camera.zoom + viewport.width / 2,
    y: (box.y - camera.y) * camera.zoom + viewport.height / 2,
    width: box.width * camera.zoom,
    height: box.height * camera.zoom,
  };
}

/** An object with more neighbours than this has no clear place worth looking for. */
const MANY_NEIGHBOURS = 64;

/** One voted object in world units: its own box, and what overlaps it. */
export interface VotedObject {
  box: Box;
  neighbours: readonly Box[];
}

/**
 * The voted objects with the plates that overlap them, in world units.
 *
 * Computed when the document changes, from the grid the hit test uses: a pan or a zoom only
 * projects these boxes, so a board of thousands of objects costs a camera frame nothing. An
 * object that holds the voted one whole, such as its section, is not in the way. Connectors
 * are not either: their stored box is not the line the board draws.
 */
export function votedObjects(
  ids: readonly string[],
  widgets: readonly Widget[],
  resolve: (id: string) => Widget | undefined,
): Map<string, VotedObject> {
  const drawn = widgets.map((widget) => resolve(widget.id) ?? widget);
  const grid = spatialIndex(drawn);
  const found = new Map<string, VotedObject>();
  for (const id of ids) {
    const widget = resolve(id);
    if (!widget) continue;
    const box = rotatedBounds(widget);
    const neighbours = grid
      .query(box)
      .filter((other) => other.id !== id)
      .map(rotatedBounds)
      .filter((other) => intersects(other, box) && !holds(other, box));
    found.set(id, { box, neighbours: neighbours.length > MANY_NEIGHBOURS ? [] : neighbours });
  }
  return found;
}

function holds(outer: Box, inner: Box): boolean {
  return (
    outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

/** A comment pin on screen: a 28 px drop above its point, with its unread mark. */
export function pinBox(point: { x: number; y: number }): Box {
  return { x: point.x - 18, y: point.y - 32, width: 36, height: 34 };
}

/**
 * World boxes of connector labels, which the board paints above objects.
 *
 * Mirrors the painter (`render.ts`): the label is a chip centred on `labelAt`, its text
 * measured in the board's font and capped at 260 world px before truncation. World
 * units on purpose — the camera moves every frame, the text does not change until the
 * document or the font does. Over-estimating is safe here: the chip simply moves a
 * little further.
 */
export function connectorLabelBoxes({
  widgets,
  resolve,
  stubs,
  fontFamily,
}: {
  widgets: readonly Widget[];
  resolve: (id: string) => Widget | undefined;
  stubs: StubOptions;
  fontFamily: string;
}): Box[] {
  const boxes: Box[] = [];
  for (const widget of widgets) {
    if (widget.type !== "connector") continue;
    const text = widget.content?.trim();
    if (!text) continue;
    const live = resolve(widget.id) ?? widget;
    const path = connectorPath(live, resolve, stubs);
    if (!path) continue;
    const at = labelPoint(path, live.labelAt);
    const fontPx = live.style?.fontSize ?? 13;
    const width = labelWidth(text, fontPx, fontFamily);
    const height = fontPx * 1.6;
    boxes.push({ x: at.x - width / 2, y: at.y - height / 2, width, height });
  }
  return boxes;
}

/** Width of the label chip in world units, as the painter draws it. */
export function labelWidth(text: string, fontPx: number, fontFamily: string): number {
  const measured = measure(text, `500 ${fontPx}px ${fontFamily}`);
  // `fitOneLine` truncates at 260, so the text can never be wider than that.
  const textWidth = Math.min(measured ?? estimate(text, fontPx), LABEL_MAX_WIDTH);
  // The painter adds 0.46 font px of padding on each side.
  return textWidth + fontPx * 0.92;
}

let measureContext: CanvasRenderingContext2D | null | undefined;

function measure(text: string, font: string): number | null {
  if (measureContext === undefined) {
    measureContext =
      typeof document === "undefined"
        ? null
        : document.createElement("canvas").getContext("2d");
  }
  if (!measureContext) return null;
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

/** Inter is not loaded in Node; this keeps the rule deterministic there. */
function estimate(text: string, fontPx: number): number {
  return text.length * fontPx * 0.62;
}
