import { type Camera, worldToScreen, zoomAt } from "@remo/canvas";
import type { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button, Icon, IconButton } from "@remo/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { cameraStore } from "../cameraStore";
import type { Tour } from "../tourTypes";
import { useCanvasWheel } from "../useCanvasWheel";
import { tourCamera, tourFrame, type Viewport } from "./geometry";
import { sample, timeline } from "./timeline";

interface PlayerProps {
  board?: BoardDocument;
  onStep?: (id: string) => void;
  action?: React.ReactNode;
  children?: React.ReactNode;
  widgets: Widget[];
  camera: Camera;
  setCamera: (camera: Camera) => void;
  viewport: Viewport;
  tour: Tour;
  startId?: string;
  startPaused?: boolean;
  onClose: () => void;
}
type Mode = "playing" | "paused" | "exploring" | "ended";

// Animated camera movement is independent of the clock. An interrupted transition
// returns to the same destination, including when the user explored halfway through.
function useFlight({ board, camera, setCamera }: PlayerProps, destination: Camera | null, exploring: boolean) {
  const current = useRef(camera);
  current.current = camera;
  const flight = useRef(0);
  const cancel = useCallback(() => cancelAnimationFrame(flight.current), []);
  useLayoutEffect(() => board ? cameraStore.beginTour() : undefined, [board]);
  const x = destination?.x, y = destination?.y, zoom = destination?.zoom;
  useLayoutEffect(() => {
    if (exploring || x == null || y == null || !zoom) return;
    const from = current.current;
    if (document.documentElement.dataset.motion === "calm" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setCamera({ x, y, zoom });
      return;
    }
    const began = performance.now();
    const tick = (now: number) => {
      const fraction = Math.min(1, Math.max(0, (now - began) / 360));
      const mix = fraction * fraction * (3 - 2 * fraction);
      if (fraction === 1) {
        setCamera({ x, y, zoom });
        return;
      }
      setCamera({
        x: from.x + (x - from.x) * mix,
        y: from.y + (y - from.y) * mix,
        zoom: from.zoom * (zoom / from.zoom) ** mix,
      });
      flight.current = requestAnimationFrame(tick);
    };
    flight.current = requestAnimationFrame(tick);
    return cancel;
  }, [x, y, zoom, exploring, cancel, setCamera]);
  return cancel;
}

type TouchPoint = { x: number; y: number };
function gesture(points: Map<number, TouchPoint>) {
  const [first, second] = points.values();
  if (!first) return null;
  if (!second) return { ...first, span: 0 };
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    span: Math.hypot(first.x - second.x, first.y - second.y),
  };
}

/** Only camera gestures reach the board. Dragging an object here must never move it. */
function ExploreSurface({ camera, setCamera, explore }: Pick<PlayerProps, "camera" | "setCamera"> & {
  explore: () => void;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const points = useRef(new Map<number, TouchPoint>()).current;
  const current = useRef(camera);
  current.current = camera;
  useCanvasWheel(surface, camera, setCamera);
  useEffect(() => {
    // The room also watches pinch gestures on document. Consume this gesture once.
    const canvas = surface.current!;
    const stop = (event: WheelEvent) => event.stopPropagation();
    canvas.addEventListener("wheel", stop);
    return () => canvas.removeEventListener("wheel", stop);
  }, []);
  return (
    <canvas
      ref={surface}
      aria-hidden="true"
      className="rm-tour-surface"
      onWheelCapture={explore}
      onPointerDown={event => {
        const { pointerId, clientX: x, clientY: y } = event;
        event.currentTarget.setPointerCapture(pointerId);
        points.set(pointerId, { x, y });
      }}
      onPointerMove={event => {
        if (!points.has(event.pointerId)) return;
        const before = gesture(points)!;
        points.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const after = gesture(points)!;
        if (before.x === after.x && before.y === after.y && before.span === after.span) return;
        explore();
        const rect = event.currentTarget.getBoundingClientRect();
        const next = before.span && after.span
          ? zoomAt(current.current, rect, {x: before.x - rect.left, y: before.y - rect.top}, after.span / before.span)
          : current.current;
        current.current = {
          ...next,
          x: next.x + (before.x - after.x) / next.zoom,
          y: next.y + (before.y - after.y) / next.zoom,
        };
        setCamera(current.current);
      }}
      onLostPointerCapture={event => points.delete(event.pointerId)}
      onPointerCancel={event => points.delete(event.pointerId)}
      onPointerUp={event => points.delete(event.pointerId)}
    />
  );
}

export function TourPlayer(props: PlayerProps) {
  if (!props.tour.order.length) return null;
  return <Playback {...props} />;
}

function Playback(props: PlayerProps) {
  const { t } = useI18n();
  const { viewport, camera, widgets, setCamera, startId, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  // A room refresh cannot replace the revision while someone is watching it.
  const [tour] = useState(props.tour);
  const line = useMemo(() => timeline(tour), [tour]);
  const [index, setIndex] = useState(() => Math.max(0, tour.order.indexOf(startId ?? "")));
  const { step, start } = line.steps[index]!;
  useLayoutEffect(() => props.onStep?.(step.stepId), [props.onStep, step.stepId]);
  const [mode, setMode] = useState<Mode>(() => document.hidden || props.startPaused ? "paused" : "playing");
  const [footer, setFooter] = useState(0);
  const position = useRef(start);
  const runningSince = useRef<number | null>(null);
  const frame = useMemo(() => tourFrame(widgets, step.target), [widgets, step.target]);
  const cancel = useFlight(props, frame && tourCamera(frame, viewport, footer), mode === "exploring");
  const last = index === line.steps.length - 1;

  useLayoutEffect(() => {
    const node = dialog.current!;
    const place = () => {
      const area = node.closest(".canvas-wrap")?.getBoundingClientRect();
      if (!area) return;
      Object.assign(node.style, {
        left: area.left + "px", top: area.top + "px",
        width: area.width + "px", height: area.height + "px",
      });
    };
    place();
    node.showModal();
    const measure = () => {
      place();
      setFooter(node.getBoundingClientRect().bottom - controls.current!.getBoundingClientRect().top);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls.current!);
    observer.observe(node.closest(".canvas-wrap") ?? node);
    return () => {
      observer.disconnect();
      node.close();
    };
  }, []);

  const elapsed = useCallback(() => position.current + (runningSince.current === null
    ? 0 : performance.now() - runningSince.current), []);
  const freeze = useCallback((next: Mode) => {
    position.current = elapsed();
    runningSince.current = null;
    setMode(next);
  }, [elapsed]);

  const seek = useCallback((to: number, autoplay: boolean) => {
    const item = line.steps[to];
    if (!item) return;
    position.current = item.start;
    runningSince.current = autoplay ? performance.now() : null;
    setIndex(to);
    setMode(autoplay ? "playing" : "paused");
  }, [line]);

  const toggle = useCallback(() => {
    if (mode === "ended") seek(0, true);
    else if (mode === "playing") freeze("paused");
    else if (frame) setMode("playing");
  }, [frame, freeze, mode, seek]);

  const missing = !frame;
  useLayoutEffect(() => {
    if (missing && mode === "playing") {
      freeze("paused");
      return;
    }
    if (mode === "playing" && runningSince.current === null) runningSince.current = performance.now();
    let raf = 0;
    const tick = () => {
      const current = sample(line, elapsed());
      if (progress.current) progress.current.style.transform = "scaleX(" + current.fraction + ")";
      if (mode !== "playing") return;
      if (current.index !== index) setIndex(current.index);
      if (current.done) freeze("ended");
      else raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [line, mode, index, missing, freeze, elapsed]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden && mode === "playing") freeze("paused");
    };
    const key = (event: KeyboardEvent) => {
      // Keep room shortcuts from editing an object behind the transparent player.
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      switch (event.key) {
        case "Escape": onClose(); break;
        case "ArrowLeft": case "PageUp": seek(index - 1, mode === "playing"); break;
        case "ArrowRight": case "PageDown": seek(index + 1, mode === "playing"); break;
        case "Home": seek(0, mode === "playing"); break;
        case "End": seek(line.steps.length - 1, mode === "playing"); break;
        case " ": if (!event.repeat) toggle(); break;
        default: return;
      }
      event.preventDefault();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("keydown", key, true);
    };
  }, [mode, freeze, index, seek, toggle, onClose, line]);

  const point = step.point ? widgets.find(widget => widget.id === step.point) : null;
  const screen = { ...viewport, x: 0, y: 0 };
  // Sticky text is centered. Place the cursor near the edge to keep it legible.
  const anchor = point?.type === "sticky_note"
    ? { x: point.x + point.width * 0.44, y: point.y - point.height * 0.38 }
    : point;
  const pointer = anchor && frame ? worldToScreen(camera, screen, anchor) : null;
  const focus = frame?.focus;
  const action = mode === "ended" ? t("tour.player.replay")
    : mode === "playing" ? t("tour.player.pause")
    : mode === "exploring" ? t("tour.player.return") : t("tour.player.resume");
  const counter = t("tour.player.step", {number: index + 1, total: line.steps.length});
  const status = missing ? t("tour.player.missing")
    : mode === "ended" ? t("tour.player.end") : t(`tour.player.${mode}`);
  return (
    <dialog
      className="rm-tour-player"
      ref={dialog}
      aria-label={tour.title}
      data-step-id={step.stepId}
      data-state={missing ? "missing" : mode}
      onCancel={event => { event.preventDefault(); onClose(); }}
    >
      {props.children}
      <ExploreSurface camera={camera} setCamera={setCamera} explore={() => {
        cancel();
        if (mode !== "exploring") freeze("exploring");
      }} />
      {focus && <div className="rm-tour-focus" aria-hidden="true" style={{
        left: worldToScreen(camera, screen, focus).x,
        top: worldToScreen(camera, screen, focus).y,
        width: focus.width * camera.zoom,
        height: focus.height * camera.zoom,
      }} />}
      {pointer && <div className="rm-tour-pointer" aria-hidden="true" style={{
        left: pointer.x,
        top: pointer.y,
      }}><Icon name="cursor" /></div>}
      {props.action}
      <div ref={controls} className="rm-tour-controls">
        <div className="rm-tour-copy" aria-live="polite" aria-atomic="true">
          <div className="rm-tour-context">
            <span>{tour.title}</span>
            <span>{counter}</span>
          </div>
          <strong>{step.title || counter}</strong>
          {step.caption && <p>{step.caption}</p>}
        </div>
        <div className="rm-tour-track" aria-hidden="true"><div ref={progress} /></div>
        <div className="rm-tour-nav">
          <span role="status">{status}</span>
          <IconButton icon="chevron-left" label={t("tour.player.previous")}
            disabled={index === 0} onClick={() => seek(index - 1, mode === "playing")} />
          <Button variant="primary" onClick={toggle} disabled={missing}
            icon={mode === "playing" ? "pause" : "play"}>{action}</Button>
          <IconButton icon="chevron-right" label={t("tour.player.next")} disabled={last}
            onClick={() => seek(index + 1, mode === "playing")} />
          <IconButton icon="close" label={t("tour.player.close")} onClick={onClose} />
        </div>
      </div>
    </dialog>
  );
}
