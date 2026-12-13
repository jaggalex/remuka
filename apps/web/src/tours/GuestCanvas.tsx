import { createPortal } from "react-dom";
import { type Camera, DEFAULT_THEME, drawWidget } from "@remo/canvas";
import { bounds, type Widget } from "@remo/model";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { canvasPaletteFromTokens } from "../canvasPalette";
import { prepareLayer } from "../painters";
import type { Tour } from "../tourTypes";
import { tourCamera, tourFrame } from "./geometry";
import { TourPlayer } from "./TourPlayer";

export interface GuestSnapshot {
  schema: 1;
  widgets: Widget[];
  tour: Tour;
}

interface Playback {
  startId?: string;
  startPaused?: boolean;
  onClose: () => void;
  onStep?: (id: string) => void;
  action?: React.ReactNode;
}

/** Isolated projection. No board session, document, presence, or room camera. */
export function GuestCanvas({
  snapshot,
  play,
  focusId,
}: {
  snapshot: GuestSnapshot;
  play?: Playback;
  focusId?: string;
}) {
  const { widgets, tour } = snapshot;
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>();
  const byId = useMemo(() => new Map(widgets.map(w => [w.id, w])), [widgets]);
  const overview = useMemo(() => ({ box: bounds(widgets) }), [widgets]);
  const target = focusId ? tour.byId[focusId]?.target : null;
  const focus = target ? tourFrame(widgets, target) : null;
  const view = camera ?? tourCamera(focus ?? overview, viewport, 0);
  const theme = useMemo(() => ({ ...DEFAULT_THEME, palette: canvasPaletteFromTokens() }), []);
  useLayoutEffect(() => {
    const element = container.current!;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const ready = viewport.width > 0 && viewport.height > 0;
  useLayoutEffect(() => {
    if (!ready) return;
    const ctx = prepareLayer(canvas.current!, viewport, true);
    if (!ctx) return;
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    ctx.save();
    ctx.translate(viewport.width / 2, viewport.height / 2);
    ctx.scale(view.zoom, view.zoom);
    ctx.translate(-view.x, -view.y);
    const resolve = (id: string) => byId.get(id);
    for (const widget of widgets) drawWidget(ctx, widget, view.zoom, { theme, straight: true, resolve });
    ctx.restore();
  }, [ready, viewport, view, widgets, theme, byId]);

  const paint = <canvas className="guest-paint" ref={canvas} aria-hidden="true" />;
  return (
    <div ref={container} className={play ? "guest-stage canvas-wrap" : "guest-thumbnail"}>
      {ready &&
        (play ? (
          <TourPlayer
            {...play}
            widgets={widgets}
            tour={tour}
            viewport={viewport}
            camera={view}
            setCamera={setCamera}
          >
            {paint}
          </TourPlayer>
        ) : (
          paint
        ))}
    </div>
  );
}

export function GuestPreview({
  snapshot,
  onClose,
  startId,
}: {
  snapshot: GuestSnapshot;
  onClose: () => void;
  startId?: string;
}) {
  return createPortal(
    <GuestCanvas snapshot={snapshot} play={{ onClose, startId, startPaused: Boolean(startId) }} />,
    document.body,
  );
}
