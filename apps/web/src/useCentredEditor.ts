import { useEffect, useRef } from "react";
import { visibleWorldRect, type Camera, type KanbanLayout } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { placedWidget } from "./canvasGeometry";

/**
 * Keep the note being edited on screen.
 *
 * A chain grown with Tab walks off the right edge after a few notes, and the editor
 * would open outside the viewport. Centring the camera on the note keeps the flow
 * going without the person having to pan.
 */
export function useCentredEditor({ editingId, widgets, layouts, camera, viewport, setCamera }: {
  editingId: string | null;
  widgets: readonly Widget[];
  layouts: Map<string, KanbanLayout>;
  camera: Camera;
  viewport: { width: number; height: number };
  setCamera: (camera: Camera) => void;
}): void {
  const centredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!editingId) return;
    // Once per editing session: panning while a note is open must not snap back.
    if (centredFor.current === editingId) return;
    const stored = widgets.find((w) => w.id === editingId);
    if (!stored) return;
    // A kanban card's box is its placement, not its stored x/y: a new card is stored at
    // (0, 0), and reading that panned the camera to the middle of the room (ADR-113).
    const widget = placedWidget(stored, layouts);
    const visible = visibleWorldRect(camera, viewport);
    const margin = 40 / camera.zoom;
    const left = widget.x - widget.width / 2;
    const top = widget.y - widget.height / 2;
    const inside =
      left >= visible.x + margin &&
      top >= visible.y + margin &&
      left + widget.width <= visible.x + visible.width - margin &&
      top + widget.height <= visible.y + visible.height - margin;
    centredFor.current = editingId;
    if (!inside) setCamera({ ...camera, x: widget.x, y: widget.y });
  }, [camera, editingId, layouts, setCamera, viewport, widgets]);
}
