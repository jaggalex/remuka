import { fitToBounds, type Camera } from "@remo/canvas";
import type { BoardDocument } from "@remo/doc";
import { bounds, type Rect, type Widget } from "@remo/model";
import { presentationCell } from "../presentationGeometry";
import type { TourTarget } from "../tourTypes";

export type Viewport = Pick<Rect, "width" | "height">;
export interface TourFrame { box: Rect; focus?: Rect }

export function targetExists(board: BoardDocument, target: TourTarget): boolean {
  if (target.kind === "widget") return Boolean(board.readWidget(target.widgetId));
  if (target.kind === "cell") {
    const frame = board.readWidget(target.frameId);
    const table = frame?.layout;
    return frame?.type === "frame" && table?.kind === "table" && table.active !== false
      && table.rows.some(row => row.id === target.rowId)
      && table.columns.some(col => col.id === target.columnId);
  }
  if (target.kind === "rect") {
    return [target.x, target.y, target.w, target.h].every(Number.isFinite)
      && target.w > 0 && target.h > 0;
  }
  return true;
}

function rectTarget({ x, y, width, height }: Rect): TourTarget {
  return { kind: "rect", x, y, w: width, h: height };
}

export function viewportTarget(camera: Camera, viewport: Viewport): TourTarget {
  const width = viewport.width / camera.zoom;
  const height = viewport.height / camera.zoom;
  return rectTarget({ x: camera.x - width / 2, y: camera.y - height / 2, width, height });
}

// A connector's own box may be empty. As in a live show, include both endpoints.
function withEnds(widgets: Widget[], read: (id: string) => Widget | undefined | null) {
  const result = [...widgets];
  for (const widget of widgets) {
    if (widget.type !== "connector") continue;
    for (const id of [widget.start?.item, widget.end?.item]) {
      const end = id && read(id);
      if (end) result.push(end);
    }
  }
  return result;
}

export function selectionTarget(board: BoardDocument, selectedIds: readonly string[]): TourTarget | null {
  const selected = selectedIds.map(id => board.readWidget(id)).filter((w): w is Widget => Boolean(w));
  if (!selected.length) return null;
  if (selected.length === 1) return {kind: "widget", widgetId: selected[0]!.id};
  return rectTarget(bounds(withEnds(selected, id => board.readWidget(id))));
}

export function tourFrame(widgets: Widget[], target: TourTarget): TourFrame | null {
  if (target.kind === "overview") return {box: bounds(widgets)};
  if (target.kind === "rect") {
    return {box: {x: target.x, y: target.y, width: target.w, height: target.h}};
  }
  const id = target.kind === "cell" ? target.frameId : target.widgetId;
  const item = widgets.find(widget => widget.id === id);
  if (!item) return null;
  if (target.kind === "cell") return presentationCell(item, widgets, target);
  return { box: bounds(withEnds([item], key => widgets.find(widget => widget.id === key))) };
}

/** Fit the canvas area above the controls. Never use a previous step's camera. */
export function tourCamera(frame: TourFrame, viewport: Viewport, footer: number): Camera {
  const bottom = Math.min(viewport.height * 0.6, footer);
  const camera = fitToBounds(frame.box, {
    x: 0, y: 0, width: viewport.width, height: viewport.height - bottom,
  }, 0.84);
  const zoom = Math.min(camera.zoom, frame.focus ? 1.6 : 2.5);
  return { x: camera.x, y: camera.y + bottom / (2 * zoom), zoom };
}
