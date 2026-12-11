import type { Rect, Widget } from "@remo/model";
import { layoutWidgetBlocks, type WidgetBlockLayout } from "./textBlocks";
import { fitNoteFont, fontFor, layoutRuns, notePadding, textFloorFor, type RichLine } from "./textLayout";
import { CODE_PADDING_EM } from "./textMetrics";

interface LabelOptions {
  cap: number;
  align: "left" | "center" | "right";
  vAlign: "top" | "middle" | "bottom";
}

export interface MeasuredLine extends RichLine {
  ascent: number;
  descent: number;
  advances: number[];
}

type LabelLayout =
  | { kind: "inline"; size: number; padding: number; lines: MeasuredLine[] }
  | { kind: "block"; block: WidgetBlockLayout };

function measureLabel(
  ctx: CanvasRenderingContext2D,
  widget: Widget,
  box: Rect,
  family: string,
  options: LabelOptions,
): LabelLayout {
  ctx.save();
  try {
    if (widget.lines?.length) {
      // Cache the layout relative to the label. The painter supplies the live position.
      const block = layoutWidgetBlocks(ctx, widget, { ...box, x: 0, y: 0 }, options.cap, family, options)!;
      return { kind: "block", block };
    }
    const standalone = widget.type === "text";
    const text = standalone ? widget.title ?? widget.content : widget.content;
    const runs = widget.runs?.length ? widget.runs : [{ text: text ?? "" }];
    const size = widget.style?.fontSize ?? (standalone
      ? 16
      : fitNoteFont(ctx, runs, box.width, box.height, options.cap, textFloorFor(widget), family));
    const padding = standalone ? 0 : notePadding(size);
    const width = standalone ? box.width : Math.max(box.width - padding * 2, 8);
    const wrapped = layoutRuns(ctx, runs, width, size, family);
    // A line's wrap width is the sum of token widths. Drawing adjacent tokens as a
    // single segment can kern them differently, so preserve the painter's advances.
    ctx.textBaseline = "alphabetic";
    const lines = wrapped.map((line) => {
      ctx.font = fontFor(size, line.segments[0], family);
      const probe = ctx.measureText("Mg");
      const advances = line.segments.map((segment) => {
        ctx.font = fontFor(size, segment, family);
        return ctx.measureText(segment.text).width + (segment.code ? 2 * size * CODE_PADDING_EM : 0);
      });
      return {
        ...line,
        advances,
        ascent: probe.actualBoundingBoxAscent || size * 0.8,
        descent: probe.actualBoundingBoxDescent || size * 0.2,
      };
    });
    return { kind: "inline", size, lines, padding };
  } finally {
    ctx.restore();
  }
}

/** One live canvas view owns the cache. Font-load completion starts a fresh generation. */
export class LabelLayoutCache {
  private readonly entries = new Map<string, { key: string; layout: LabelLayout; frame: number }>();
  private retainedChars = 0;
  private frame = 0;

  beginFrame(): void {
    this.frame++;
  }

  clear(): void {
    this.entries.clear();
    this.retainedChars = 0;
  }

  measure(ctx: CanvasRenderingContext2D, widget: Widget, box: Rect, family: string, options: LabelOptions): LabelLayout {
    // Yjs snapshots and drag previews may replace the widget object between frames.
    // Key the text by value, including marks, list structure and checkbox state.
    const source = widget.lines?.length ? widget.lines : widget.runs?.length ? widget.runs :
      widget.type === "text" ? widget.title ?? widget.content : widget.content;
    const key = JSON.stringify([widget.type, Boolean(widget.lines?.length), source, box.width, box.height, family,
      widget.style?.fontSize, options.cap, options.align, options.vAlign]);
    const entry = this.entries.get(widget.id);
    if (entry?.key === key) {
      this.entries.delete(widget.id);
      entry.frame = this.frame;
      this.entries.set(widget.id, entry);
      return entry.layout;
    }

    const layout = measureLabel(ctx, widget, box, family, options);
    if (entry) {
      this.entries.delete(widget.id);
      this.retainedChars -= entry.key.length;
    }
    if (key.length > 16_384) return layout;
    // Both short labels and very rich labels have a budget. Keep the current
    // frame's working set: a sequential pass over one more label than fits
    // should miss on the overflow, not evict every label needed in the next pass.
    while (this.entries.size >= 2048 || this.retainedChars + key.length > 1_048_576) {
      const [oldestId, oldest] = this.entries.entries().next().value!;
      if (this.frame && oldest.frame === this.frame) return layout;
      this.entries.delete(oldestId);
      this.retainedChars -= oldest.key.length;
    }
    this.entries.set(widget.id, { key, layout, frame: this.frame });
    this.retainedChars += key.length;
    return layout;
  }
}

export function layoutWidgetLabel(
  ctx: CanvasRenderingContext2D, widget: Widget, box: Rect, family: string,
  options: LabelOptions, cache?: LabelLayoutCache,
): LabelLayout {
  return cache ? cache.measure(ctx, widget, box, family, options) : measureLabel(ctx, widget, box, family, options);
}
