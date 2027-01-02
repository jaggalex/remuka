import { useCallback, useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from "react";
import { fitToBounds, unionBox, visibleWorldRect, zoomAt, type Camera } from "@remo/canvas";
import { rotatedBounds, type Rect, type Widget } from "@remo/model";
import { fitTidyPreview } from "./proposalStore";
import { boardObjectBounds } from "./boardObjectBounds";
import { cameraStore, type CameraSource } from "./cameraStore";
import { canvasEdges, useCanvasEdges } from "./edges/canvasEdges";
import { cameraShowing } from "./edges/freeSpot";
import type { BoardSettings } from "./settings";

export type FitObjects = (ids: readonly string[]) => boolean;

/** Up to this width the bar of a selection is pinned to the top (`object-bars.css`). */
const PINNED_BAR_WIDTH = 640;
const EDITOR_GAP = 12;

/** The camera is centred on the full canvas; move the fitted content into its exposed area. */
function fitUnobstructed(bounds: Rect, viewport: Rect, left: number, bottom: number): Camera {
  const centered = fitToBounds(bounds, viewport);
  const width = viewport.width - left;
  const height = viewport.height - bottom;
  if (width <= 0 || height <= 0) return centered;
  const horizontalMargin = (viewport.width - bounds.width * centered.zoom) / 2;
  const verticalMargin = (viewport.height - bounds.height * centered.zoom) / 2;
  if (horizontalMargin >= left && verticalMargin >= bottom) return centered;
  const fit = fitToBounds(bounds, { x: 0, y: 0, width, height });
  return { x: fit.x - left / (2 * fit.zoom), y: fit.y + bottom / (2 * fit.zoom), zoom: fit.zoom };
}

/**
 * The camera fit and the two HUD zoom buttons.
 *
 * `BoardCanvas` was at the 800-line limit when the edge "+" arrived (ADR-093). This is
 * one reason to change on its own: the viewport arithmetic and the once-per-load fit
 * do not need the gesture machine or the chrome around them.
 */
export function useBoardCameraFit({
  camera,
  setCamera,
  viewport,
  canvasRef,
  widgets,
  selectedIds,
  editingId,
  widgetById,
  fitKey,
  synced,
  connected,
  writtenHere,
  fitObjectsRef,
  connectors,
}: {
  camera: Camera;
  setCamera: (camera: Camera, source?: CameraSource) => void;
  viewport: { width: number; height: number };
  canvasRef: RefObject<HTMLDivElement | null>;
  widgets: Widget[];
  selectedIds: readonly string[];
  editingId: string | null;
  widgetById: (id: string) => Widget | undefined;
  fitKey: string;
  synced: boolean;
  connected: boolean;
  /** This tab wrote the object, the room did not send it. */
  writtenHere: (id: string) => boolean;
  fitObjectsRef: Ref<FitObjects>;
  connectors: BoardSettings["connectors"];
}) {
  const frameBounds = useCallback((target: Rect | null, avoidControls = true, source?: CameraSource) => {
    if (!target || !viewport.width || !viewport.height) return false;
    const surface = { x: 0, y: 0, ...viewport };
    const canvas = canvasRef.current;
    if (avoidControls && canvas) {
      const box = canvas.getBoundingClientRect();
      const rail = canvas.parentElement?.querySelector(".tool-rail-panel")?.getBoundingClientRect();
      const hud = canvas.querySelector(".canvas-hud")?.getBoundingClientRect();
      const left = rail?.width ? Math.max(0, rail.right - box.left) : 0;
      const edges = canvasEdges.get();
      const bottom = edges.compact ? edges.surface.height - edges.layout.free.bottom
        : hud?.height ? Math.max(0, box.bottom - hud.top) : 0;
      setCamera(fitUnobstructed(target, surface, left, bottom), source);
    } else {
      setCamera(fitToBounds(target, surface), source);
    }
    return true;
  }, [canvasRef, setCamera, viewport]);
  useImperativeHandle(fitObjectsRef, () => ids => frameBounds(boardObjectBounds(ids, widgetById, {
    max: connectors.stubMax, ratio: connectors.stubRatio,
  }), true, "jump"), [connectors.stubMax, connectors.stubRatio, frameBounds, widgetById]);

  const fitContents = useCallback((avoidControls: boolean, whole = false) => {
    const ids = selectedIds.length && !whole ? selectedIds : widgets.map(widget => widget.id);
    const boxes = ids.map(widgetById).filter((widget): widget is Widget => Boolean(widget)).map(rotatedBounds);
    frameBounds(unionBox(boxes), avoidControls);
  }, [frameBounds, selectedIds, widgetById, widgets]);

  // Properties take half of a small screen: the object they change stays in the other half,
  // at the zoom the person chose (ADR-366 §3).
  const { panelOpen, surface: { width, height } } = useCanvasEdges();
  const chosen = useRef(selectedIds);
  chosen.current = selectedIds;
  useEffect(() => {
    if (!panelOpen) return;
    const boxes = chosen.current.map(widgetById).filter((widget): widget is Widget => Boolean(widget));
    const bounds = unionBox(boxes.map(rotatedBounds));
    const { surface, layout } = canvasEdges.get();
    const next = bounds && cameraShowing(bounds, cameraStore.get(), surface, layout.free);
    if (next) setCamera(next);
    // Only when the panel opens or the screen turns: choosing or moving an object keeps the view.
  }, [panelOpen, width, height]);

  // On a phone the text controls are pinned to the top of the canvas (object-bars.css), and in
  // the half that properties leave they would lie on the very text being written.
  useEffect(() => {
    if (!panelOpen || !editingId || width > PINNED_BAR_WIDTH) return;
    const frame = requestAnimationFrame(() => {
      const canvas = canvasRef.current;
      const bar = canvas?.querySelector(".sticky-bar")?.getBoundingClientRect();
      const widget = widgetById(editingId);
      if (!canvas || !bar?.height || !widget) return;
      const { surface, layout } = canvasEdges.get();
      const top = bar.bottom - canvas.getBoundingClientRect().top + EDITOR_GAP;
      const bounds = rotatedBounds(widget);
      const camera = cameraStore.get();
      // A note taller than what is left keeps its first lines in sight.
      const bottom = Math.max(layout.free.bottom, top + bounds.height * camera.zoom);
      const next = cameraShowing(bounds, camera, surface, { ...layout.free, top, bottom });
      if (next) setCamera(next);
    });
    return () => cancelAnimationFrame(frame);
    // Once per editing: a pan while the text is open must not snap back.
  }, [panelOpen, editingId, width, height]);

  /** Zoom around the middle of the canvas, for the two HUD buttons. */
  const zoomBy = useCallback(
    (factor: number) => {
      setCamera(
        zoomAt(
          camera,
          { x: 0, y: 0, width: viewport.width, height: viewport.height },
          { x: viewport.width / 2, y: viewport.height / 2 },
          factor,
        ),
      );
    },
    [camera, setCamera, viewport.height, viewport.width],
  );

  const inView = (content: Widget[]) => {
    const box = unionBox(content.map((widget) => rotatedBounds(widget)));
    if (!box) return false;
    const view = visibleWorldRect(camera, viewport);
    return (
      box.x >= view.x &&
      box.y >= view.y &&
      box.x + box.width <= view.x + view.width &&
      box.y + box.height <= view.y + view.height
    );
  };

  const fittedFor = useRef<string | null>(null);
  /** The camera the last automatic fit left, while nobody has moved it (ADR-360). */
  const automatic = useRef<Camera | null>(null);
  const openedEmpty = useRef<string | null>(null);
  const arrived = useRef(false);
  /** The view the objects made without a connection were last shown in. */
  const offlineView = useRef<Camera | null>(null);

  useEffect(() => {
    if (viewport.width <= 1 || viewport.height <= 1) return;
    // An edit can come before the room does, one's own or somebody else's. The fit belongs to
    // the room, so a room that is loading waits for it, and one without a connection is fitted
    // again when it arrives (ADR-380).
    if (!arrived.current && !synced && connected) return;
    const arriving = !arrived.current && synced;
    if (arriving) {
      arrived.current = true;
      // A link, a host or a slide has already brought the person to a place in the room.
      if (cameraStore.isAimed()) {
        fittedFor.current = `${fitKey}@${window.innerWidth}x${window.innerHeight}`;
        return;
      }
      // A view chosen while working offline is the person's.
      if (!offlineView.current || offlineView.current === cameraStore.get()) fittedFor.current = null;
      // The room had nothing: what this tab has written is where the person is looking.
      openedEmpty.current = widgets.every((widget) => writtenHere(widget.id)) ? fitKey : null;
    }
    if (!widgets.length) {
      if (synced || !arrived.current) openedEmpty.current = fitKey;
      return;
    }
    // Opening or resizing an inspector changes the canvas, not the user's chosen camera.
    const key = `${fitKey}@${window.innerWidth}x${window.innerHeight}`;
    if (fittedFor.current === key) return;
    const turned = fittedFor.current?.startsWith(`${fitKey}@`);
    fittedFor.current = key;
    // A turned device or a resized window keeps the view a person chose: the camera names
    // the centre of the canvas, so the same place stays in the middle at the same zoom.
    if (turned && cameraStore.get() !== automatic.current) return;
    // A room that opened empty keeps its view when its first content is already in
    // sight — the first note appears where the person is looking, at the current zoom
    // (ADR-197) — or is a server draft. Content larger than the view is fitted once.
    if (
      openedEmpty.current === fitKey &&
      (inView(widgets) || widgets.every((widget) => widget.agent?.skill === "room-draft"))
    ) {
      if (!arrived.current) offlineView.current = cameraStore.get();
      return;
    }
    // The note being written is selected; the fit of a room that arrives is not about it.
    fitContents(false, arriving);
    automatic.current = cameraStore.get();
    if (!arrived.current) offlineView.current = automatic.current;
  }, [connected, fitContents, fitKey, synced, viewport.height, viewport.width, widgets, writtenHere]);

  const fit = () => {
    if (!fitTidyPreview(canvasRef.current)) fitContents(true);
  };
  return { fit, zoomBy };
}
