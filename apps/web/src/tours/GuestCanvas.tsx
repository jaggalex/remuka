import { createPortal } from "react-dom";
import { type Camera, DEFAULT_THEME, drawWidget } from "@remo/canvas";
import { bounds, type Widget } from "@remo/model";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { canvasPaletteFromTokens } from "../canvasPalette";
import { prepareLayer } from "../painters";
import { readTour, type WireTour } from "./tourWire";
import { sample, timeline } from "./timeline";
import { hiddenWithEdges } from "./accentGeometry";
import type { PlayerAction } from "./TourPlayer";
import { tourCamera, tourFrame } from "./geometry";
import { TourPlayer } from "./TourPlayer";

export interface GuestSnapshot {
  schema: 1 | 2;
  widgets: Widget[];
  tour: WireTour;
}

interface Playback {
  startId?: string;
  startPaused?: boolean;
  startEnded?: boolean;
  onClose: () => void;
  onStep?: (id: string) => void;
  action?: PlayerAction;
  startOffsetMs?: number;
}

/** Isolated projection. No board session, document, presence, or room camera. */
export function GuestCanvas({
  snapshot,
  play,
  focusId,
  offsetMs,
}: {
  snapshot: GuestSnapshot;
  play?: Playback;
  focusId?: string;
  offsetMs?: number;
}) {
  const { widgets } = snapshot;
  const tour = useMemo(() => readTour(snapshot.tour), [snapshot]);
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  const omitted = useMemo(() => {
    if (play) return hidden;
    const line = timeline(tour);
    const start = line.steps.find(item => item.step.stepId === focusId)?.start ?? 0;
    const ids = sample(line, start + (offsetMs ?? 0)).cues?.hidden;
    return ids && hiddenWithEdges(widgets, ids);
  }, [tour, widgets, hidden, play, focusId, offsetMs]);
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
    for (const widget of widgets) if (!omitted?.has(widget.id)) drawWidget(ctx, widget, view.zoom, { theme, straight: true, resolve });
    ctx.restore();
  }, [ready, viewport, view, widgets, theme, byId, omitted]);

  const paint = <canvas className="guest-paint" ref={canvas} aria-hidden="true" />;
  return (
    <div ref={container} className={play ? "guest-stage canvas-wrap" : "guest-thumbnail"}>
      {ready &&
        (play ? (
          <TourPlayer
            {...play}
            onVisibility={setHidden}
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
  startOffsetMs,
}: {
  snapshot: GuestSnapshot;
  onClose: () => void;
  startId?: string;
  startOffsetMs?: number;
}) {
  return createPortal(
    <GuestCanvas snapshot={snapshot} play={{ onClose, startId, startOffsetMs, startPaused: Boolean(startId) }} />,
    document.body,
  );
}
