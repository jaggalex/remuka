import type { Widget } from "@remo/model";
import { validFrontVisual, type FrontVisual } from "@remo/model/front-visual";
// Original Remuka paths. Keep this version immutable for published tours.
import art from "./stickerArt.v1.json";
import { measureContext } from "./measure";
import { layoutWidgetBlocks } from "./textBlocks";
import { fitNoteFont, layoutRuns, textFloorFor } from "./textLayout";
import { lineHeightFor, notePadding, DEFAULT_FONT_FAMILY } from "./textMetrics";

/** Reserve only the space left after fitting the original text at full height. */
export function stickerVisualTop(
  widget: Widget,
  cap: number,
  family = DEFAULT_FONT_FAMILY,
  ctx: CanvasRenderingContext2D | null = measureContext(),
) {
  if (widget.type !== "sticky_note" || !validFrontVisual(widget.frontVisual) || !ctx) return 0;
  const { width, height } = widget;
  let required = 0;
  ctx.save();
  if (widget.lines?.length) {
    const block = layoutWidgetBlocks(ctx, widget, widget, cap, family);
    required = block ? block.layout.height + block.padding * 2 : height;
  } else if (widget.runs?.length || widget.content) {
    const runs = widget.runs?.length ? widget.runs : [{ text: widget.content ?? "" }];
    const size =
      widget.style?.fontSize ?? fitNoteFont(ctx, runs, width, height, cap, textFloorFor(widget), family);
    const padding = notePadding(size);
    required =
      layoutRuns(ctx, runs, Math.max(width - padding * 2, 8), size, family).length * lineHeightFor(size) +
      padding * 2;
  }
  ctx.restore();
  const space = Math.min(width - 8, height * 0.4, height - required);
  return space >= 22 ? space : 0;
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
    ctx.fillText(visual.value, 0, 0, 90);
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
