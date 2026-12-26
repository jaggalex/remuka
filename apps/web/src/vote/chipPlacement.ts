import {
  connectorPath,
  labelPoint,
  spatialIndex,
  type Camera,
  type StubOptions,
} from "@remo/canvas";
import { paintOrder, rotatedBounds, type Widget } from "@remo/model";

/**
 * Where the vote counter sits on its object, and which form it takes (ADR-119.3, ADR-366 §5).
 *
 * The chip belongs to the object, not to the camera: it is pinned inside the object's
 * bottom-right corner by the same 8 px for every object and every zoom level, and the
 * object itself is never moved to make room. It never leaves the visible part of its
 * object: when the corner is taken by a connector's label, an object lying above, a comment
 * pin or a panel, it looks along the object's bottom edge and then up; when a form does not
 * fit, it takes a smaller one, and an object too small even for a number shows none.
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
 * the number, which is the button itself while a session runs; `bare` — the number alone.
 */
export type ChipForm = "full" | "compact" | "mini" | "count" | "bare";

/** The least target of a press; the number is drawn smaller in its middle. */
const TARGET = 24;

/** One form: its largest size in any state, and the object it needs. */
export interface ChipShape {
  form: ChipForm;
  width: number;
  height: number;
  least: { width: number; height: number };
  /** It carries a button, so the object can be voted for. */
  button: boolean;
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
  const small = { form: "bare" as const, width: count + 4, height: 20 };
  const number = { form: "count" as const, width: Math.max(TARGET, count + 4), height: TARGET };
  const fit = (shape: Omit<ChipShape, "least" | "button">): ChipShape =>
    ({ ...shape, least: shape, button: running && shape.form !== "bare" });
  if (!running) {
    const width = count + words + 28;
    const height = touch ? 44 : 32;
    return [
      { form: "full", width, height, least: { width: width + 2 * CHIP_INSET, height: 2 * height }, button: false },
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
    button: true,
  };
  return touch
    ? [full, fit({ form: "compact", width: count + 52, height: 44 }), fit({ form: "mini", width: count + 32, height: 24 }), fit(number), fit(small)]
    : [full, fit({ form: "compact", width: count + 32, height: 24 }), fit(number), fit(small)];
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

interface Around {
  /** Pins, panels and counters already placed: never touched. */
  hard: readonly Box[];
  /** Objects lying above this one and connector labels: kept clear, or covered least. */
  soft: readonly Box[];
}

/** The rows to try, from the bottom: at equal steps, and right above and below each obstacle. */
function rowsOf(top: number, last: number, height: number, around: readonly Box[]): number[] {
  const step = Math.max(SLIDE_STEP, (last - top) / ROWS);
  const rows: number[] = [];
  for (let y = last; y > top; y -= step) rows.push(y);
  for (const box of around) {
    for (const y of [box.y - height, box.y + box.height]) if (y > top && y < last) rows.push(y);
  }
  return [...rows.sort((a, b) => b - a), Math.min(top, last)];
}

/**
 * A place for one form inside the visible part of the object: along the bottom, then up.
 * With `overlap` it may lie on what is soft, where it covers the least of it.
 */
function findPlace(
  object: Box,
  area: Box,
  shape: ChipShape,
  { hard, soft }: Around,
  { inset, overlap }: { inset: number; overlap: boolean },
): { at: Omit<PlacedChip, "form">; covers: number } | null {
  if (object.width < shape.least.width || object.height < shape.least.height) return null;
  const insetX = Math.min(inset, (object.width - shape.width) / 2);
  const insetY = Math.min(inset, (object.height - shape.height) / 2);
  const left = Math.max(object.x + insetX, area.x);
  const top = Math.max(object.y + insetY, area.y);
  const lastX = Math.min(object.x + object.width - insetX, area.x + area.width) - shape.width;
  const lastY = Math.min(object.y + object.height - insetY, area.y + area.height) - shape.height;
  // A form that fits exactly may miss by a rounding error of the zoom.
  if (lastX < left - ROUNDING || lastY < top - ROUNDING) return null;
  // The last step is short: the strip an upper object leaves free is at the very edge.
  const next = (value: number, to: number, end: number) => (value > end + ROUNDING ? Math.max(to, end) : -Infinity);
  let best: ReturnType<typeof findPlace> = null;
  for (const y of rowsOf(top, lastY, shape.height, [...hard, ...soft])) {
    for (let x = lastX; x >= left - ROUNDING; ) {
      const rect = { x, y, width: shape.width, height: shape.height };
      const hit = hard.find((box) => intersects(rect, box)) ?? (overlap ? undefined : soft.find((box) => overlapArea(rect, box) > ROUNDING * shape.width));
      if (hit) {
        // Straight past the obstacle, never less than one step.
        x = next(x, Math.min(x - SLIDE_STEP, hit.x - shape.width), left);
        continue;
      }
      const covers = overlap ? soft.reduce((sum, box) => sum + overlapArea(rect, box), 0) : 0;
      if (!best || covers < best.covers) {
        best = { at: { right: x + shape.width, bottom: y + shape.height, above: Math.max(0, y - top) }, covers };
      }
      if (!covers) return best;
      x = next(x, x - SLIDE_STEP, left);
    }
  }
  return best;
}

/**
 * The form and the place of one counter (ADR-366 §5).
 *
 * Voting comes before a clear place. A form with a button looks for a place clear of what
 * lies above the object, close to its edge if need be; with none it covers as little of it
 * as it can. With no room for the "+" beside the number, the number is the button. The bare
 * number is left for an object smaller than a target, or for one whose only free place is
 * beside a pin.
 */
export function placeChip({ object, area, shapes, blocked, covered }: {
  /** The object's box on screen. */
  object: Box;
  /** The part of the canvas a counter may use: without the rail and the very edges. */
  area: Box;
  shapes: readonly ChipShape[];
  /** Pins, panels and other counters: a chip under one cannot be used, over one it hides it. */
  blocked: readonly Box[];
  /** Objects above this one and connector labels: the chip keeps clear of them while it can. */
  covered: readonly Box[];
}): PlacedChip | null {
  const near = (box: Box) => intersects(box, object);
  const around = { hard: blocked.filter(near), soft: covered.filter(near) };
  const voting = shapes.some((shape) => shape.button);
  const plus = shapes.filter(hasPlus);
  const number = shapes.filter((shape) => shape.button && !hasPlus(shape));
  const rest = shapes.filter((shape) => !shape.button);
  for (const forms of [plus, number, rest]) {
    // The number alone stands closer to the edge: beside a pin every pixel counts.
    const inset = voting && forms !== plus ? CHIP_INSET / 2 : CHIP_INSET;
    const insets = around.soft.length ? [inset, 0] : [inset];
    for (const at of insets) {
      for (const shape of forms) {
        const place = findPlace(object, area, shape, around, { inset: at, overlap: false });
        if (place) return { form: shape.form, ...place.at };
      }
    }
    if (!around.soft.length) continue;
    // Over a neighbour the smallest form covers least, and leaves room for its counter.
    for (const shape of [...forms].reverse()) {
      const [usual, edge] = insets.map((at) => findPlace(object, area, shape, around, { inset: at, overlap: true }));
      const place = usual && (!edge || edge.covers >= usual.covers) ? usual : edge;
      if (place) return { form: shape.form, ...place.at };
    }
  }
  return null;
}

const hasPlus = (shape: ChipShape) => shape.button && shape.form !== "count";

/**
 * How a pile shares its room: from the front or the back, in small forms or with the number
 * for a button, packed close.
 */
const PILE_WAYS: readonly { back?: boolean; small?: boolean; close?: boolean; number?: boolean }[] = [
  {}, { small: true }, { small: true, close: true }, { back: true, small: true },
  { number: true }, { number: true, close: true }, { back: true, number: true },
];

/**
 * Every counter on the screen, pile by pile. The front object goes first and the ones below
 * find their place around its counter, so no counter lies on another and every button can be
 * pressed. A pile too tight for that is shared in another way that leaves more buttons.
 */
export function placeChips({ voted, area, shapesOf, blocked, labels, onScreen, canvas }: {
  /** Front to back, as `votedObjects` returns them. */
  voted: ReadonlyMap<string, VotedObject>;
  area: Box;
  shapesOf: (id: string) => readonly ChipShape[];
  blocked: readonly Box[];
  /** Connector labels on screen. */
  labels: readonly Box[];
  onScreen: (box: Box) => Box;
  canvas: Box;
}): Map<string, PlacedChip> {
  type Member = { id: string; object: Box; shapes: readonly ChipShape[]; covered: Box[] };
  const piles = new Map<string, Member[]>();
  for (const [id, { box, above, pile }] of voted) {
    const object = onScreen(box);
    // An object that left the canvas has no counter to show; a half-visible one keeps it.
    if (!intersects(object, canvas)) continue;
    const member = { id, object, shapes: shapesOf(id), covered: [...labels, ...above.map(onScreen)] };
    piles.set(pile, [...(piles.get(pile) ?? []), member]);
  }

  const share = (members: readonly Member[], { back, small, close, number }: (typeof PILE_WAYS)[number]) => {
    const placed: { id: string; place: PlacedChip; box: Box; shape: ChipShape }[] = [];
    for (const { id, object, shapes, covered } of back ? [...members].reverse() : members) {
      const least = shapes.filter(hasPlus).at(-1);
      const forms = number || small ? shapes.filter((shape) => (small && shape === least) || !hasPlus(shape)) : shapes;
      const place = placeChip({
        object, area, shapes: forms,
        blocked: [...blocked, ...placed.map((chip) => chip.box)],
        covered: close ? [] : covered,
      });
      if (!place) continue;
      const shape = shapes.find((entry) => entry.form === place.form)!;
      const { width, height } = shape;
      placed.push({ id, place, shape, box: { x: place.right - width, y: place.bottom - height, width, height } });
    }
    return placed;
  };

  const places = new Map<string, PlacedChip>();
  for (const members of piles.values()) {
    let best = share(members, {});
    // Every object with a button first, then every button a "+".
    const score = (placed: typeof best) =>
      placed.reduce((sum, { shape }) => sum + (shape.button ? members.length + 1 : 0) + (hasPlus(shape) ? 1 : 0), 0);
    const wanted = members.reduce((sum, { object, shapes }) => {
      const fits = shapes.filter(({ least }) => least.width <= object.width && least.height <= object.height);
      return sum + (fits.some((shape) => shape.button) ? members.length + 1 : 0) + (fits.some(hasPlus) ? 1 : 0);
    }, 0);
    for (const way of members.length > 1 ? PILE_WAYS.slice(1) : []) {
      if (score(best) >= wanted) break;
      const other = share(members, way);
      if (score(other) > score(best)) best = other;
    }
    for (const { id, place, box } of best) {
      // A finger's target grows upwards, and stops at the counter that stands there.
      const over = best.filter((other) => other.box.y < box.y && other.box.x < box.x + box.width && box.x < other.box.x + other.box.width);
      const above = Math.min(place.above, ...over.map((other) => box.y - other.box.y - other.box.height));
      places.set(id, { ...place, above: Math.max(0, above) });
    }
  }
  return places;
}

function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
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

/** One voted object in world units: its own box, and what lies above it. */
export interface VotedObject {
  box: Box;
  above: readonly Box[];
  /** Voted objects that touch each other share this name. */
  pile: string;
}

/** Kinds that hide all that is under them; a frame, a text or an outline does not. */
const OPAQUE = new Set<Widget["type"]>(["sticky_note", "image"]);

/**
 * The voted objects, front to back, with the objects that lie above each, in world units.
 *
 * Computed when the document changes, from the grid the hit test uses: a pan or a zoom only
 * projects these boxes, so a board of thousands of objects costs a camera frame nothing.
 * What lies below is not in the way: the counter belongs to the object in front. Nor is an
 * object that holds the voted one whole, such as a raised section; but one hidden whole
 * under a note or a picture has no counter, which would read as the upper one's. Connectors
 * are skipped: their stored box is not the line the board draws.
 */
export function votedObjects(
  ids: readonly string[],
  widgets: readonly Widget[],
  resolve: (id: string) => Widget | undefined,
): Map<string, VotedObject> {
  const drawn = widgets.map((widget) => resolve(widget.id) ?? widget);
  const layer = new Map(paintOrder(drawn).map((widget, at) => [widget.id, at]));
  const grid = spatialIndex(drawn);
  const found = new Map<string, VotedObject>();
  const wanted = new Set(ids);
  const piles = new Map<string, string>();
  const pileOf = (id: string): string => {
    let name = id;
    while (piles.has(name)) name = piles.get(name)!;
    return name;
  };
  const front = [...ids].sort((a, b) => (layer.get(b) ?? 0) - (layer.get(a) ?? 0));
  for (const id of front) {
    const widget = resolve(id);
    if (!widget) continue;
    const box = rotatedBounds(widget);
    const over = grid.query(box).filter((other) =>
      other.id !== id && other.type !== "connector" && layer.get(other.id)! > layer.get(id)!);
    if (over.some((other) => OPAQUE.has(other.type) && !other.rotation && holds(rotatedBounds(other), box))) continue;
    for (const other of over) {
      if (wanted.has(other.id) && pileOf(other.id) !== pileOf(id)) piles.set(pileOf(id), pileOf(other.id));
    }
    const above = over.map(rotatedBounds).filter((other) => intersects(other, box) && !holds(other, box));
    found.set(id, { box, above: above.length > MANY_NEIGHBOURS ? [] : above, pile: id });
  }
  for (const [id, object] of found) object.pile = pileOf(id);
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
