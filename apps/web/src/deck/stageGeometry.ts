import type { DeckFormatId } from "@remo/deck";
import type { Rect } from "@remo/model";

/**
 * The stage's geometry (ADR-337, BUILD-BRIEF §12.1).
 *
 * The slide is a fixed deck rectangle, not a percentage of the viewport: the brief's
 * table names a size and a position for each supported screen, because the slide must
 * keep the same 1080-unit type scale while the dark surround absorbs the extra room.
 * The four rows are the measured Figma frames; a viewport between them keeps the
 * nearest row's margins and shrinks the card rather than inventing a fifth design.
 *
 * This module is pure: no DOM, no design tokens, no React. The component turns the
 * numbers into inline geometry and CSS handles the colours.
 */
export interface StageViewport {
  width: number;
  height: number;
}

export interface StageBar {
  /** Figma: 48 at 1440/1920, 44 at 1024, 40 at 390. */
  height: number;
  /** Distance from the bottom edge: 24 / 32, 16, 12. */
  bottom: number;
  /** The widest the bar may grow; it is centred. */
  maxWidth: number;
}

export interface StageGeometry {
  /** The dark stage, always the whole viewport. */
  viewport: StageViewport;
  /** The slide card: the frame's rectangle fitted into the safe area. */
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
  bar: StageBar;
  /** The phone bar is icon-only and has no notes button (brief §12.1, §13). */
  iconOnly: boolean;
  showNotes: boolean;
  /** A table step's line is not shown in the phone bar. */
  showStep: boolean;
  /** The audience exit is the brief's 32 × 32 control at every size (§12.3). */
  exitSize: number;
}

/**
 * The presenter bar's control model (Figma 167:2795, 174:156372).
 *
 * The mockup draws compact 28 px controls on desktop/tablet and a 44 px counter well;
 * the phone keeps 32 px touch targets instead (brief §16), drops the dividers and the
 * counter well, and uses the mockup's 2 px gap — which keeps the visible bar at ~188 px
 * rather than the old 210.
 */
export interface StageBarLayout {
  control: 28 | 32;
  counter: 44 | 0;
  dividers: boolean;
}

export function stageBarLayout(geometry: StageGeometry): StageBarLayout {
  return geometry.iconOnly
    ? { control: 32, counter: 0, dividers: false }
    : { control: 28, counter: 44, dividers: true };
}

interface StageRow {
  /** The row applies from this viewport width upward. */
  minWidth: number;
  margin: { top: number; side: number; bottom: number };
  /** The measured slide rectangle at the row's own viewport. */
  slide: Record<DeckFormatId, { left: number; top: number; width: number; height: number }>;
  bar: StageBar;
  radius: number;
}

/** The brief's table, widest first. `left`/`top` are the measured Figma positions. */
export const STAGE_ROWS: readonly StageRow[] = [
  {
    minWidth: 1600,
    margin: { top: 64, side: 160, bottom: 116 },
    slide: {
      "16:9": { left: 160, top: 64, width: 1600, height: 900 },
      "4:3": { left: 360, top: 64, width: 1200, height: 900 },
    },
    bar: { height: 48, bottom: 32, maxWidth: 560 },
    radius: 12,
  },
  {
    minWidth: 1200,
    margin: { top: 56, side: 64, bottom: 96 },
    slide: {
      "16:9": { left: 80, top: 70, width: 1280, height: 720 },
      "4:3": { left: 240, top: 70, width: 960, height: 720 },
    },
    bar: { height: 48, bottom: 24, maxWidth: 560 },
    radius: 12,
  },
  {
    minWidth: 700,
    margin: { top: 40, side: 40, bottom: 80 },
    slide: {
      "16:9": { left: 64, top: 112, width: 896, height: 504 },
      "4:3": { left: 176, top: 112, width: 672, height: 504 },
    },
    bar: { height: 44, bottom: 16, maxWidth: 480 },
    radius: 12,
  },
  {
    minWidth: 0,
    margin: { top: 24, side: 16, bottom: 72 },
    slide: {
      "16:9": { left: 16, top: 297, width: 358, height: 201 },
      "4:3": { left: 61, top: 297, width: 268, height: 201 },
    },
    bar: { height: 40, bottom: 12, maxWidth: 358 },
    radius: 6,
  },
];

/** The row a viewport uses; the widest row whose minimum it reaches. */
export function stageRowFor(width: number): StageRow {
  return STAGE_ROWS.find((row) => width >= row.minWidth) ?? STAGE_ROWS[STAGE_ROWS.length - 1]!;
}

/**
 * The stage at this viewport and deck format.
 *
 * At a measured viewport this reproduces the brief's numbers exactly. At any other size
 * the card keeps the row's margins and is centred in the remaining safe area, shrinking
 * only when it would not fit. It is never enlarged: a 390 design stretched to 600 would
 * lie about the phone layout.
 */
export function stageGeometry(
  viewport: StageViewport,
  format: DeckFormatId,
): StageGeometry {
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));
  const row = stageRowFor(width);
  const spec = row.slide[format];
  const availableWidth = Math.max(1, width - row.margin.side * 2);
  const availableHeight = Math.max(1, height - row.margin.top - row.margin.bottom);
  const scale = Math.min(1, availableWidth / spec.width, availableHeight / spec.height);
  const slideWidth = Math.max(1, Math.round(spec.width * scale));
  const slideHeight = Math.max(1, Math.round(spec.height * scale));
  const left = Math.round((width - slideWidth) / 2);
  const top = Math.floor(row.margin.top + (availableHeight - slideHeight) / 2);
  const phone = row.minWidth === 0;
  return {
    viewport: { width, height },
    left,
    top,
    width: slideWidth,
    height: slideHeight,
    radius: row.radius,
    bar: {
      ...row.bar,
      maxWidth: Math.min(row.bar.maxWidth, Math.max(1, width - row.margin.side * 2)),
    },
    iconOnly: phone,
    showNotes: !phone,
    showStep: !phone,
    exitSize: 32,
  };
}

/** The slide card as a rectangle, for the DOM border/shadow and the canvas clip. */
export function stageRect(geometry: StageGeometry): Rect {
  return {
    x: geometry.left,
    y: geometry.top,
    width: geometry.width,
    height: geometry.height,
  };
}

/**
 * Fit a source box inside an area without distortion (the stage's frame letterbox).
 *
 * A 4:3 frame on a 16:9 deck is shown whole, with deck paper on the sides; it is never
 * stretched to the card. An on-format frame maps exactly.
 */
export function containRect(
  source: { width: number; height: number },
  area: Rect,
): Rect {
  const scale = Math.min(
    area.width / Math.max(1, source.width),
    area.height / Math.max(1, source.height),
  );
  const width = Math.max(1, source.width * scale);
  const height = Math.max(1, source.height * scale);
  return {
    x: area.x + (area.width - width) / 2,
    y: area.y + (area.height - height) / 2,
    width,
    height,
  };
}

/** The union of the boxes, or null when none is present. */
export function unionRects(rects: ReadonlyArray<Rect | null | undefined>): Rect | null {
  const found = rects.filter((rect): rect is Rect => Boolean(rect));
  if (!found.length) return null;
  const left = Math.min(...found.map((rect) => rect.x));
  const top = Math.min(...found.map((rect) => rect.y));
  const right = Math.max(...found.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...found.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * A box of the slide's aspect that contains `rect` plus its padding.
 *
 * The rendered picture has the slide's aspect, so drawing it into the card cannot
 * stretch a sticky or a text block. The object is centred and gets equal breathing room
 * on the tight axis; the deck paper fills the rest.
 */
export function aspectBox(rect: Rect, aspect: number, padding: number): Rect {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const paddedWidth = Math.max(1, rect.width + padding * 2);
  const paddedHeight = Math.max(1, rect.height + padding * 2);
  const width = Math.max(paddedWidth, paddedHeight * safeAspect);
  const height = width / safeAspect;
  return {
    x: rect.x + rect.width / 2 - width / 2,
    y: rect.y + rect.height / 2 - height / 2,
    width,
    height,
  };
}

/**
 * The crop a table step shows: the cell, its row and column headers, and a margin.
 *
 * The deck stage is still one card of the deck's format, so the crop is widened to that
 * aspect around the same centre. The rest of the table is painted by the same frame
 * image and simply falls outside the card, which is the brief's "cropped by the stage
 * viewport".
 */
export function tableCropBox(
  cell: Rect,
  columnHeader: Rect | null | undefined,
  rowHeader: Rect | null | undefined,
  aspect: number,
  padding: number,
): Rect {
  const union = unionRects([cell, columnHeader, rowHeader]) ?? cell;
  return aspectBox(union, aspect, padding);
}

/** Where one step's picture sits: the world it covers and the card it is drawn into. */
export interface StageFrame {
  /** The world rectangle the step paints: a frame, or the cropped table cell. */
  box: Rect;
  /** The screen rectangle that picture fills on the stage (`plan.dest`). */
  dest: Rect;
}

function holds(rect: Rect, point: { x: number; y: number }): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/**
 * A pointer on the stage as a point on the current step (ADR-337 §12).
 *
 * The presenter publishes world coordinates, not screen pixels, so every audience maps
 * the same point through its own card. A table step is already cropped in `box` and an
 * off-format frame is already fitted in `dest`, so the two rectangles are the whole
 * mapping. A pointer outside `dest` is off the slide and reports nothing.
 */
export function stageScreenToWorld(
  point: { x: number; y: number },
  frame: StageFrame,
): { x: number; y: number } | null {
  if (!holds(frame.dest, point)) return null;
  const scaleX = frame.box.width / Math.max(1, frame.dest.width);
  const scaleY = frame.box.height / Math.max(1, frame.dest.height);
  return {
    x: frame.box.x + (point.x - frame.dest.x) * scaleX,
    y: frame.box.y + (point.y - frame.dest.y) * scaleY,
  };
}

/** A point on the current step as a screen position, or null when it is off the slide. */
export function stageWorldToScreen(
  point: { x: number; y: number },
  frame: StageFrame,
): { x: number; y: number } | null {
  if (!holds(frame.box, point)) return null;
  const scaleX = frame.dest.width / Math.max(1, frame.box.width);
  const scaleY = frame.dest.height / Math.max(1, frame.box.height);
  return {
    x: frame.dest.x + (point.x - frame.box.x) * scaleX,
    y: frame.dest.y + (point.y - frame.box.y) * scaleY,
  };
}

/**
 * Where the audience draws the presenting peer's cursor, or null.
 *
 * The presenter's own pointer is native, so the dot is audience-only; a peer cursor
 * outside the step's box is off the slide and hidden.
 */
export function stageAudienceCursor(
  mode: "presenter" | "audience",
  cursor: { x: number; y: number } | null,
  frame: StageFrame,
): { x: number; y: number } | null {
  if (mode !== "audience" || !cursor) return null;
  return stageWorldToScreen(cursor, frame);
}
