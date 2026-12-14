import type { Widget } from "@remo/model";
import { validFrontVisual, type FrontVisual } from "@remo/model/front-visual";
// Original Remuka paths. Keep this version immutable for published tours.
import art from "./stickerArt.v1.json";
import { measureContext } from "./measure";
import { layoutWidgetBlocks } from "./textBlocks";
import { fitNoteFont, layoutRuns, textFloorFor } from "./textLayout";
import { lineHeightFor, notePadding, DEFAULT_FONT_FAMILY } from "./textMetrics";

/** All offsets are relative to the top of the sheet, in board units. */
export function stickerVisualLayout(
  widget: Widget,
  cap: number,
  family = DEFAULT_FONT_FAMILY,
  ctx: CanvasRenderingContext2D | null = measureContext(),
  editing = false,
) {
  if (widget.type !== "sticky_note" || !validFrontVisual(widget.frontVisual) || !ctx) return null;
  const { width, height } = widget;
  let caption = 0;
  let padding = 0;
  ctx.save();
  if (widget.lines?.length) {
    const block = layoutWidgetBlocks(ctx, widget, widget, cap, family);
    caption = block?.layout.height ?? height;
    padding = block?.padding ?? 0;
  } else if (editing || widget.runs?.length || widget.content) {
    const runs = widget.runs?.length ? widget.runs : [{ text: widget.content ?? "" }];
    const size =
      widget.style?.fontSize ?? fitNoteFont(ctx, runs, width, height, cap, textFloorFor(widget), family);
    padding = notePadding(size);
    const lines = layoutRuns(ctx, runs, Math.max(width - padding * 2, 8), size, family);
    // Leave room for the caret when the last character is deleted.
    caption = Math.max(lines.length, editing ? 1 : 0) * lineHeightFor(size);
  }
  ctx.restore();

  const gap = caption ? height * 0.045 : 0;
  const margin = Math.max(padding, height * 0.085);
  const size = Math.min(height * 0.36, width - 8, height - 2 * margin - caption - gap);
  if (size < 16) return null;
  if (!caption) return { size, centerY: height / 2, textTop: 0 };

  const free = height - size - gap - caption;
  const align = widget.style?.textVAlign ?? "middle";
  const lift = Math.min(height * 0.015, Math.max(0, free / 2 - margin));
  const leading = align === "top" ? margin : align === "bottom" ? free - padding : free / 2 - lift;
  // Middle alignment shifts the caption by half the inset. Bottom alignment
  // keeps its original baseline; top alignment already includes text padding.
  const textTop = align === "middle" ? size + gap - 2 * lift
    : align === "top" ? leading + size + gap - padding : size + gap;
  return { size, centerY: leading + size / 2, textTop };
}

const paths = new Map<string, Path2D>();
export function paintStickerVisual(
  ctx: CanvasRenderingContext2D,
  visual: FrontVisual,
  x: number,
  y: number,
  size: number,
) {
  if (!validFrontVisual(visual)) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 92, size / 92);
  if (visual.kind === "emoji") {
    ctx.font = '72px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.fillStyle = art.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const ink = ctx.measureText(visual.value);
    const offset = (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2;
    ctx.fillText(visual.value, 0, Number.isFinite(offset) ? offset : 0, 90);
  } else if (typeof Path2D !== "undefined") {
    ctx.translate(-45, -40);
    ctx.lineCap = ctx.lineJoin = "round";
    for (const { d, fill, stroke, width } of art.drawings[visual.key as keyof typeof art.drawings] ?? []) {
      const path = paths.get(d) ?? new Path2D(d);
      paths.set(d, path);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill(path);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke(path);
    }
  }
  ctx.restore();
}
