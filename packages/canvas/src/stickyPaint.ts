import { stickerVisualLayout, paintStickerVisual } from "./stickerVisual";
import {
  hasBackSide,
  ink as inkOn,
  inkFor,
  mix,
  PAPER_LADDER,
  shade,
  stickyFill,
  type StickySide,
  type Widget,
} from "@remo/model";
import { drawClipMark } from "./clipMark";
import type { FlipFrame } from "./flipMotion";
import { deviceScale, roundRect } from "./path";
import { withAlpha, type CanvasPalette } from "./palette";
import { STICKER_HOVER, stickerShadow } from "./stickerMotion";
import type { LabelLayoutCache } from "./labelLayoutCache";
import { drawTextInBox } from "./textPaint";
import { textCapFor } from "./textLayout";

/**
 * A sticky note: the paper sheet of ADR-181, the hand of ADR-265 and the ink of ADR-273.
 *
 * Lifted out of the widget switch so `render.ts` stays inside its line budget; the
 * painter is the same code, and the note still owns its tilt, its cast shadow and its
 * text block. A two-sided note adds the folded corner and, on the back, the side label
 * and its text (ADR-320).
 */

/** The sticky sheet in world units: radius, and the shadow under the bottom edge. */
export const STICKY_RADIUS = 2;
export const STICKY_SHADOW = { offset: 12, blur: 14, inset: 6, dx: 2 } as const;
/** How much lighter the upper-left corner is and how much darker the lower-right one. */
export const STICKY_SHEEN = { light: 0.3, dark: -0.03 } as const;
/** The back label: a 20-unit row with a 14-unit glyph and 13-unit word. */
const BACK_LABEL = { height: 20, icon: 14, gap: 6, pad: 6, font: 13, inset: 12 } as const;
/** How far the back text starts below the top edge, leaving the label row. */
export const BACK_TEXT_TOP = 28;

/** The six tilts a sticky note can have, in degrees (ADR-265 §3.2; same set as the mockups). */
export const STICKY_TILTS = [-1.6, 1.2, -0.6, 1.8, -1.1, 0.7] as const;

/** A note's own tilt: a stable hash of its id picks one of STICKY_TILTS. */
export function stickyTilt(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return STICKY_TILTS[(hash >>> 0) % STICKY_TILTS.length]!;
}

/**
 * The folded corner in world units (ADR-320).
 *
 * 13 % of the smaller side, growing with the object, clamped to 10–48 screen pixels so
 * the fold stays recognisable at 50 % and does not dominate at 200 %.
 */
export function stickyFoldSize(width: number, height: number, zoom: number): number {
  const natural = Math.min(width, height) * 0.13;
  return Math.min(Math.max(natural, 10 / zoom), 48 / zoom);
}

/** The sheet with the corner cut away, in the same directions as the old roundRect. */
function sheetPath(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; width: number; height: number },
  fold: number,
): void {
  const { x: left, y: top, width, height } = box;
  const right = left + width;
  const bottom = top + height;
  const radius = STICKY_RADIUS;
  ctx.beginPath();
  ctx.moveTo(left + radius, top);
  ctx.lineTo(right - radius, top);
  ctx.quadraticCurveTo(right, top, right, top + radius);
  if (fold > 0) {
    ctx.lineTo(right, bottom - fold);
    // The fold line from (S,0) to (0,S), scaled from the 18-unit drawing.
    ctx.bezierCurveTo(
      right - (3.5 * fold) / 18,
      bottom - fold + (5.5 * fold) / 18,
      right - (12 * fold) / 18,
      bottom - fold + (14 * fold) / 18,
      right - fold,
      bottom,
    );
  } else {
    ctx.lineTo(right, bottom - radius);
    ctx.quadraticCurveTo(right, bottom, right - radius, bottom);
  }
  ctx.lineTo(left + radius, bottom);
  ctx.quadraticCurveTo(left, bottom, left, bottom - radius);
  ctx.lineTo(left, top + radius);
  ctx.quadraticCurveTo(left, top, left + radius, top);
  ctx.closePath();
}

/** The folded-over flap: the area between the fold line and the curled outer edge. */
function flapPath(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; width: number; height: number },
  fold: number,
): void {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const x = right - fold;
  const y = bottom - fold;
  const s = fold;
  ctx.beginPath();
  ctx.moveTo(x + s, y);
  ctx.bezierCurveTo(
    x + (14.5 * s) / 18,
    y + (5.5 * s) / 18,
    x + (6 * s) / 18,
    y + (14 * s) / 18,
    x,
    y + s,
  );
  ctx.bezierCurveTo(
    x + (0.4 * s) / 18,
    y + (12.5 * s) / 18,
    x + (1.4 * s) / 18,
    y + (7 * s) / 18,
    x + (3.8 * s) / 18,
    y + (4.2 * s) / 18,
  );
  ctx.bezierCurveTo(
    x + (6.6 * s) / 18,
    y + (1.6 * s) / 18,
    x + (12 * s) / 18,
    y + (0.4 * s) / 18,
    x + s,
    y,
  );
  ctx.closePath();
}

/** The little sheet-with-a-folded-corner glyph inside the «Оборот» chip. */
function backGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  colour: string,
): void {
  const u = size / 24;
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2.25 * u;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x + 4.5 * u, y + 5.5 * u);
  ctx.lineTo(x + 4.5 * u, y + 18.5 * u);
  ctx.lineTo(x + 14 * u, y + 19.5 * u);
  ctx.lineTo(x + 19.5 * u, y + 14 * u);
  ctx.lineTo(x + 19.5 * u, y + 5.5 * u);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 14 * u, y + 19.5 * u);
  ctx.lineTo(x + 14 * u, y + 14 * u);
  ctx.lineTo(x + 19.5 * u, y + 14 * u);
  ctx.stroke();
  ctx.restore();
}

export interface StickyPaint {
  labelLayouts?: LabelLayoutCache;
  palette: CanvasPalette;
  fontFamily: string;
  fontCap: { S: number; M: number; L: number };
  /** How much the sheet is in hand, 0…1 (ADR-265 §4.2). */
  hand: number;
  /** Paint paper square: no tilt, e.g. for a card in a column. */
  straight: boolean;
  editing: boolean;
  shadowBoost: boolean;
  /** The word on a two-sided note's back label; the app passes its translation. */
  backLabel: string;
  /** The turn in flight (ADR-320 §4): body scale, text opacity and the side on screen. */
  flip?: FlipFrame | null;
  /** A personal peek at this side (ADR-325); it wins over the room's confirmed side. */
  side?: StickySide | null;
}

export function paintSticky(
  ctx: CanvasRenderingContext2D,
  widget: Widget,
  zoom: number,
  paint: StickyPaint,
): void {
  const { palette } = paint;
  const left = widget.x - widget.width / 2;
  const top = widget.y - widget.height / 2;
  const fill = stickyFill(widget.style?.fillColor);
  const side = paint.side ?? paint.flip?.side ?? (widget.side === "back" ? "back" : "front");
  const flipScale = paint.flip?.scale ?? 1;
  const textAlpha = paint.flip?.textAlpha ?? 1;
  const twoSided = hasBackSide(widget);
  const fold = twoSided ? stickyFoldSize(widget.width, widget.height, zoom) : 0;

  // Paper is never laid perfectly straight (ADR-265 §3.2): each note keeps a small tilt
  // of its own, so every participant and every reload sees the same one. A note being
  // selected or edited straightens up: handles and the editor are square.
  const hand = paint.hand;
  const tilt =
    paint.editing || paint.straight ? 0 : stickyTilt(widget.id) * (1 - hand);
  ctx.save();
  ctx.translate(widget.x, widget.y + (STICKER_HOVER.lift * hand) / zoom);
  const grown = 1 + STICKER_HOVER.scale * hand;
  ctx.scale(grown, grown);
  if (tilt) ctx.rotate((tilt * Math.PI) / 180);
  ctx.translate(-widget.x, -widget.y);

  // Only the sheet narrows. The selection outline and handles are painted by the caller
  // from the unchanged box, and the text fades instead of being squashed (Д2 §4).
  ctx.save();
  if (flipScale !== 1) {
    ctx.translate(widget.x, widget.y);
    ctx.scale(flipScale, 1);
    ctx.translate(-widget.x, -widget.y);
  }

  // The sheet itself, lighter where the light falls (upper left) than at the far corner.
  // The back is the same sheet mirrored: its cut corner is bottom-left. The shadow is
  // mirrored with it, so the shadow plate leaves the cut corner out on both sides.
  const scale = deviceScale(ctx, zoom) * stickerShadow(hand, paint.shadowBoost);
  const inset = Math.min(STICKY_SHADOW.inset, widget.width / 4);
  ctx.save();
  if (side === "back") {
    ctx.translate(2 * left + widget.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.save();
  ctx.shadowColor = palette.stickerCast;
  ctx.shadowBlur = STICKY_SHADOW.blur * scale;
  ctx.shadowOffsetX = STICKY_SHADOW.dx * scale;
  ctx.shadowOffsetY = STICKY_SHADOW.offset * scale;
  ctx.fillStyle = fill;
  ctx.fillRect(
    left + inset,
    top + widget.height / 2,
    Math.max(widget.width - inset * 2 - fold, 1),
    widget.height / 2,
  );
  ctx.restore();
  const sheen = ctx.createLinearGradient(left, top, left + widget.width, top + widget.height);
  if (sheen) {
    sheen.addColorStop(0, shade(fill, STICKY_SHEEN.light));
    sheen.addColorStop(1, shade(fill, STICKY_SHEEN.dark));
  }
  if (fold > 0) {
    sheetPath(ctx, { x: left, y: top, width: widget.width, height: widget.height }, fold);
  } else {
    // A one-sided note keeps the exact rounded rectangle the baselines were drawn with.
    roundRect(ctx, left, top, widget.width, widget.height, STICKY_RADIUS);
  }
  ctx.fillStyle = sheen ?? fill;
  ctx.fill();

  // A note has an edge: without one a pale note on the board's pale background is
  // a rectangle you have to guess at (ADR-030). The edge is derived ink on the sheet's
  // own fill (ADR-273), so it reads on every colour in both themes.
  ctx.strokeStyle = inkOn(fill, "line");
  ctx.lineWidth = 1 / zoom;
  if (fold > 0) {
    ctx.stroke();
  } else {
    roundRect(
      ctx,
      left + 0.5 / zoom,
      top + 0.5 / zoom,
      widget.width - 1 / zoom,
      widget.height - 1 / zoom,
      STICKY_RADIUS,
    );
    ctx.stroke();
  }

  if (fold > 0) {
    // The turned-over corner: a warm underside, a diagonal shade and its own hard shadow.
    // The mix is derived from the paper; no literal colour and no theme token (ADR-273).
    const underside = mix(fill, 0.55, PAPER_LADDER[0]);
    ctx.save();
    flapPath(ctx, { x: left, y: top, width: widget.width, height: widget.height }, fold);
    ctx.shadowColor = palette.stickerFoldCast;
    ctx.shadowBlur = 3 * scale;
    ctx.shadowOffsetX = -1.5 * scale;
    ctx.shadowOffsetY = -1.5 * scale;
    ctx.fillStyle = underside;
    ctx.fill();
    ctx.restore();

    ctx.save();
    flapPath(ctx, { x: left, y: top, width: widget.width, height: widget.height }, fold);
    ctx.clip();
    const foldShade = ctx.createLinearGradient(
      left + widget.width - fold,
      top + widget.height,
      left + widget.width,
      top + widget.height - fold,
    );
    foldShade.addColorStop(0, palette.stickerFoldShade);
    foldShade.addColorStop(0.45, palette.stickerShade);
    foldShade.addColorStop(1, withAlpha(palette.stickerFoldShade, 0));
    ctx.fillStyle = foldShade;
    ctx.fillRect(left, top, widget.width, widget.height);
    ctx.restore();
  }
  ctx.restore();
  ctx.restore();

  // The text colour follows the fill unless a person chose one: a deep note with dark
  // text is a note whose content nobody can read (ADR-038, ADR-273 §2.3).
  const ink = inkFor(fill, widget.style?.textColor);
  ctx.fillStyle = ink.color;

  if (textAlpha > 0 && side === "back") {
    ctx.save();
    ctx.globalAlpha *= textAlpha;
    drawBackLabel(ctx, widget, left, top, zoom, paint, ink.color);
    ctx.restore();
  }

  // Notes and shapes share one text block: same Auto sizing, same alignment,
  // same runs. Two implementations would drift (ADR-033). The back starts below the
  // label row; its own runs and lines come from the shared back text.
  const visual = side === "front"
    ? stickerVisualLayout(widget, textCapFor(widget, paint.fontCap), paint.fontFamily, ctx, paint.editing)
    : null;
  const textTop = side === "back" ? BACK_TEXT_TOP : (visual?.textTop ?? 0);
  if (visual && widget.frontVisual && textAlpha > 0) {
    ctx.save();
    ctx.globalAlpha *= textAlpha;
    paintStickerVisual(ctx, widget.frontVisual, left + widget.width / 2, top + visual.centerY, visual.size);
    ctx.restore();
  }
  if (!paint.editing && textAlpha > 0) {
    const textWidget =
      side === "back"
        ? {
            ...widget,
            content: widget.backContent ?? "",
            runs: widget.backRuns,
            lines: widget.backLines,
          }
        : widget;
    const clipped = drawTextInBox(
      ctx,
      textWidget,
      {
        x: left,
        y: top + textTop,
        width: widget.width,
        height: widget.height - textTop,
      },
      paint.fontFamily,
      {
        labelLayouts: paint.labelLayouts,
        cap: textCapFor(widget, paint.fontCap),
        align: widget.style?.textAlign ?? "center",
        vAlign: widget.style?.textVAlign ?? "middle",
        clip: true,
        palette,
        ground: fill,
        halo: ink.halo,
        haloWidth: 1.5 / zoom,
        alpha: textAlpha,
      },
    );
    if (clipped) {
      ctx.save();
      ctx.globalAlpha *= textAlpha;
      drawClipMark(
        ctx,
        { x: left, y: top, width: widget.width, height: widget.height },
        zoom,
        palette,
        side === "front" && twoSided ? fold : 0,
      );
      ctx.restore();
    }
  }
  ctx.restore();
}

/** The «Оборот» chip: glyph plus word, or only the glyph when the note is narrow. */
function drawBackLabel(
  ctx: CanvasRenderingContext2D,
  widget: Widget,
  left: number,
  top: number,
  zoom: number,
  paint: StickyPaint,
  colour: string,
): void {
  const compact = widget.width * zoom < 120;
  const { height, icon, gap, pad, font, inset } = BACK_LABEL;
  ctx.save();
  ctx.font = `600 ${font}px ${paint.fontFamily}`;
  const word = compact ? "" : paint.backLabel;
  const wordWidth = word ? ctx.measureText(word).width : 0;
  const width = pad * 2 + icon + (word ? gap + wordWidth : 0);
  const x = left + inset;
  const y = top + inset;
  roundRect(ctx, x, y, width, height, height / 2);
  ctx.fillStyle = paint.palette.stickerChip;
  ctx.fill();
  backGlyph(ctx, x + pad, y + (height - icon) / 2, icon, colour);
  if (word) {
    ctx.fillStyle = colour;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(word, x + pad + icon + gap, y + height / 2);
  }
  ctx.restore();
}
