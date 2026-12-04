import { DEFAULT_THEME, imageFieldsOf } from "@remo/canvas";
import { snapshotFromUpdate, colorForAccount } from "@remo/doc";
import { rotatedBounds } from "@remo/model";
import { layoutsFor, paintExportObjects, paintWatermark, scopeBounds, scopeWidgets } from "./exportRender";

/** The sync worker has its own JS realm. It passes bytes across the boundary, never a live Y.Doc. */
export function coverScene(update: Uint8Array, view?: { frameId?: string; watermark?: string }) {
  const { widgets, kanbanStates, tags, coverFrameId } = snapshotFromUpdate(update);
  const frame = widgets.find((widget) => widget.type === "frame" && widget.id === (view ? view.frameId : coverFrameId));
  if (view?.frameId && !frame) return null;
  const scoped = frame ? scopeWidgets(widgets, [frame.id], "frame") : widgets;
  // A cover always shows the question, even when the room is showing answers (ADR-320).
  const painted = view ? scoped : scoped.map((widget) =>
    widget.type === "sticky_note" ? { ...widget, side: "front" as const } : widget,
  );
  const layouts = layoutsFor(widgets, kanbanStates);
  const box = frame && !view ? rotatedBounds(frame) : scopeBounds(scoped, layouts);
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const theme = { ...DEFAULT_THEME, assigneeColor: colorForAccount, tags: new Map(Object.entries(tags)) };
  // Full views fit the whole export scope, including children protruding from a frame.
  // Covers intentionally fill and crop a fixed-size tile.
  const scale = box
    ? view ? Math.min(2, 1440 / Math.max(1, box.width, box.height))
           : Math.max(640 / Math.max(1, box.width), 360 / Math.max(1, box.height))
    : 1;
  const width = view && box ? Math.max(1, Math.ceil(box.width * scale)) : 640;
  const height = view && box ? Math.max(1, Math.ceil(box.height * scale)) : 360;
  const left = box ? box.x + (box.width - width / scale) / 2 : 0;
  const top = box ? box.y + (box.height - height / scale) / 2 : 0;
  const fileIds = new Set<string>();
  for (const widget of scoped) {
    if (widget.type !== "image") continue;
    const bounds = rotatedBounds(widget);
    if (bounds.x > left + width / scale || bounds.x + bounds.width < left ||
      bounds.y > top + height / scale || bounds.y + bounds.height < top) continue;
    const id = imageFieldsOf(widget).fileId;
    if (id) fileIds.add(id);
  }
  return {
    width, height, scale, box: { x: left, y: top, width: width / scale, height: height / scale }, fileIds: [...fileIds],
    paint(ctx: CanvasRenderingContext2D, images: Map<string, ImageBitmap>) {
      ctx.fillStyle = theme.palette.canvas;
      ctx.fillRect(0, 0, width, height);
      if (!box) return;
      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.scale(scale, scale);
      ctx.translate(-box.x - box.width / 2, -box.y - box.height / 2);
      paintExportObjects(ctx, {
        widgets, theme, image: (widget) => images.get(imageFieldsOf(widget).fileId ?? "") ?? null,
        imageUnavailable: (widget) => !images.has(imageFieldsOf(widget).fileId ?? ""),
      }, painted, layouts, byId, scale);
      ctx.restore();
      if (view?.watermark) paintWatermark(ctx, width, height, view.watermark, theme);
    },
  };
}
