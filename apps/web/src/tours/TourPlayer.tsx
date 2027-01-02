import { useTourDialog } from "./useTourDialog";
import { type Camera, worldToScreen } from "@remo/canvas";
import type { BoardDocument } from "@remo/doc";
import type { Vec2, Widget } from "@remo/model";
import { Button, Icon, IconButton } from "@remo/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { cameraStore } from "../cameraStore";
import type { Tour } from "../tourTypes";
import { useCanvasWheel } from "../useCanvasWheel";
import { SAFARI_GESTURES } from "../safariPinch";
import { cameraStep, touchSpan } from "../touchPoints";
import { tourCamera, tourFrame, type Viewport } from "./geometry";
import { sample, timeline } from "./timeline";
import { accentGeometry, hiddenWithEdges } from "./accentGeometry";
import { TourEffect } from "./TourEffect";
import { openTour } from "./openTour";

export type PlayerAction = (capture: () => { stepId: string; offsetMs: number; ended: boolean }) => React.ReactNode;

interface PlayerProps {
  board?: BoardDocument;
  onVisibility?: (hidden: ReadonlySet<string> | null) => void;
  onStep?: (id: string) => void;
  action?: PlayerAction;
  children?: React.ReactNode;
  widgets: Widget[];
  camera: Camera;
  setCamera: (camera: Camera) => void;
  viewport: Viewport;
  tour: Tour;
  startId?: string;
  startOffsetMs?: number;
  startPaused?: boolean;
  startEnded?: boolean;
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

/** Only camera gestures reach the board. Dragging an object here must never move it. */
function ExploreSurface({ camera, setCamera, explore }: Pick<PlayerProps, "camera" | "setCamera"> & {
  explore: () => void;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const points = useRef(new Map<number, Vec2>()).current;
  const current = useRef(camera);
  current.current = camera;
  const leave = useRef(explore);
  leave.current = explore;
  useCanvasWheel(surface, camera, setCamera);
  useEffect(() => {
    // The room also watches pinch gestures on document. Consume this gesture once.
    const canvas = surface.current!;
    const stop = (event: Event) => event.stopPropagation();
    canvas.addEventListener("wheel", stop);
    for (const type of SAFARI_GESTURES) canvas.addEventListener(type, stop);
    const pinched = () => leave.current();
    canvas.addEventListener("gesturestart", pinched);
    return () => {
      canvas.removeEventListener("wheel", stop);
      for (const type of SAFARI_GESTURES) canvas.removeEventListener(type, stop);
      canvas.removeEventListener("gesturestart", pinched);
    };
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
        const before = touchSpan(points.values())!;
        points.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const after = touchSpan(points.values())!;
        if (before.x === after.x && before.y === after.y && before.span === after.span) return;
        explore();
        const rect = event.currentTarget.getBoundingClientRect();
        current.current = cameraStep(current.current, rect, before, after);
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

function timeLabel(ms: number) {
  const seconds = Math.floor(Math.round(ms) / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function Playback(props: PlayerProps) {
  const { t } = useI18n();
  const { viewport, camera, widgets, setCamera, startId, onClose } = props;
  const { dialog, controls, footer } = useTourDialog();
  // A guest's page has no room behind the player and nobody to follow.
  const inRoom = Boolean(props.board);
  const closing = useRef(onClose);
  closing.current = onClose;
  useLayoutEffect(() => inRoom
    ? openTour({ dialog: dialog.current!, close: () => closing.current() }) : undefined, [dialog, inRoom]);
  const progress = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const scrub = useRef<HTMLInputElement>(null);
  // A room refresh cannot replace the revision while someone is watching it.
  const [tour] = useState(props.tour);
  const line = useMemo(() => timeline(tour), [tour]);
  const timed = tour.schema === 2;
  const [initial] = useState(() => {
    const first = Math.max(0, tour.order.indexOf(startId ?? ""));
    const { start, end } = line.steps[first]!;
    return Math.min(end - 1, start + Math.max(0, props.startOffsetMs ?? 0));
  });
  const [scene, setScene] = useState(() => sample(line, initial));
  const { index, cues } = scene;
  const { step, start } = line.steps[index]!;
  useLayoutEffect(() => props.onStep?.(step.stepId), [props.onStep, step.stepId]);
  const [mode, setMode] = useState<Mode>(() => props.startEnded ? "ended" : document.hidden || (props.startPaused ?? props.startOffsetMs != null) ? "paused" : "playing");
  const position = useRef(initial);
  const runningSince = useRef<number | null>(null);
  const frame = useMemo(() => tourFrame(widgets, step.target), [widgets, step.target]);
  const destination = frame && tourCamera(frame, viewport, footer);
  const exploring = mode === "exploring";
  const cancel = useFlight(props, destination, exploring);
  const flying = !!destination && (camera.x !== destination.x || camera.y !== destination.y ||
    camera.zoom !== destination.zoom);
  const accent = exploring ? undefined : cues?.accent;
  const geometry = useMemo(
    () => accent && frame ? accentGeometry(accent.anchor, widgets, frame.box) : null,
    [accent, widgets, frame],
  );
  const hiddenIds = cues?.hidden;
  const hidden = useMemo(() => !timed || exploring || !hiddenIds ? null : hiddenWithEdges(widgets, hiddenIds),
    [widgets, hiddenIds, exploring, timed]);
  const { onVisibility } = props;
  useLayoutEffect(() => {
    onVisibility?.(hidden);
    return () => onVisibility?.(null);
  }, [hidden, onVisibility]);
  const stops = useMemo(() => {
    if (!timed || props.board || line.steps.length !== 1) return [];
    const entries = [...(step.accents ?? []), ...(step.captions ?? [])];
    return Array.from(new Set([0, ...entries.map(cue => cue.startMs)])).sort((a, b) => a - b);
  }, [timed, props.board, line, step]);
  const fragments = stops.length > 1;
  const navIndex = fragments ? stops.filter(at => at <= scene.offsetMs).length - 1 : index;
  const last = navIndex === (fragments ? stops : line.steps).length - 1;

  const elapsed = useCallback(() => position.current + (runningSince.current === null
    ? 0 : performance.now() - runningSince.current), []);
  const freeze = useCallback((next: Mode) => {
    position.current = elapsed();
    runningSince.current = null;
    setMode(next);
  }, [elapsed]);

  const moveTo = useCallback((time: number, autoplay: boolean) => {
    position.current = time;
    runningSince.current = autoplay ? performance.now() : null;
    setScene(sample(line, time));
    setMode(time >= line.total ? "ended" : autoplay ? "playing" : "paused");
  }, [line]);
  const seek = useCallback((to: number, autoplay: boolean) => {
    if (fragments) {
      if (stops[to] !== undefined) moveTo(stops[to]!, autoplay);
      return;
    }
    const item = line.steps[to];
    if (item) moveTo(item.start, autoplay);
  }, [line, moveTo, fragments, stops]);

  const broken = accent && !geometry ? accent : undefined;
  const toggle = useCallback(() => {
    if (mode === "ended") seek(0, true);
    else if (mode === "playing") freeze("paused");
    else if (broken) moveTo(start + broken.endMs, true);
    else if (frame) setMode("playing");
  }, [frame, freeze, mode, seek, moveTo, start, broken]);

  const missing = !frame;
  useLayoutEffect(() => {
    if ((missing || broken) && mode === "playing") {
      freeze("paused");
      return;
    }
    if (mode === "playing" && runningSince.current === null) runningSince.current = performance.now();
    let raf = 0;
    const tick = () => {
      const current = sample(line, elapsed());
      if (clock.current) {
        const total = Math.ceil(line.total / 1000) * 1000;
        const value = timeLabel(current.done || mode === "ended" ? total : current.fraction * line.total) + " / " + timeLabel(total);
        if (clock.current.textContent !== value) clock.current.textContent = value;
      }
      if (progress.current) progress.current.style.transform = "scaleX(" + current.fraction + ")";
      if (scrub.current) scrub.current.value = String(current.fraction * line.total);
      if (current.index !== scene.index || current.cues !== scene.cues) setScene(current);
      if (mode !== "playing") return;
      if (current.done) freeze("ended");
      else raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [line, mode, scene, missing, broken, freeze, elapsed]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden && mode === "playing") freeze("paused");
    };
    const key = (event: KeyboardEvent) => {
      // Keep room shortcuts from editing an object behind the transparent player.
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      // Space presses the button of an invitation drawn over the tour, as Enter does.
      if (event.key === " " && (event.target as Element).closest?.(".follow-invite")) return;
      if (event.target === scrub.current && event.key !== "Escape" && event.key !== " ") return;
      switch (event.key) {
        case "Escape": onClose(); break;
        case "ArrowLeft": case "PageUp": seek(navIndex - 1, mode === "playing"); break;
        case "ArrowRight": case "PageDown": seek(navIndex + 1, mode === "playing"); break;
        case "Home": seek(0, mode === "playing"); break;
        case "End": seek((fragments ? stops : line.steps).length - 1, mode === "playing"); break;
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
  }, [mode, freeze, navIndex, seek, toggle, onClose, line, fragments, stops]);

  const point = step.point && !accent && !hidden?.has(step.point) ? widgets.find(widget => widget.id === step.point) : null;
  const screen = { ...viewport, x: 0, y: 0 };
  // Sticky text is centered. Place the cursor near the edge to keep it legible.
  const anchor = point?.type === "sticky_note"
    ? { x: point.x + point.width * 0.44, y: point.y - point.height * 0.38 }
    : point;
  const pointer = anchor && frame ? worldToScreen(camera, screen, anchor) : null;
  const focus = frame?.focus;
  const action = mode === "ended" ? t("tour.player.replay")
    : broken ? t("tour.player.skipAccent")
    : mode === "playing" ? t("tour.player.pause")
    : mode === "exploring" ? t("tour.player.return") : t("tour.player.resume");
  const single = timed && line.steps.length === 1;
  const counter = t("tour.player.step", {number: index + 1, total: line.steps.length});
  const status = missing || broken ? t("tour.player.missing")
    : mode === "ended" ? t("tour.player.end") : t(`tour.player.${mode}`);
  return (
    <dialog
      className="rm-tour-player"
      ref={dialog}
      aria-label={tour.title}
      data-step-id={step.stepId}
      data-timed={timed || undefined}
      data-accent-id={accent?.id}
      data-caption-id={cues?.caption?.id}
      data-hidden-count={hidden?.size}
      data-state={missing ? "missing" : mode}
      onCancel={event => { event.preventDefault(); onClose(); }}
    >
      {props.children}
      <ExploreSurface camera={camera} setCamera={setCamera} explore={() => {
        cancel();
        if (mode !== "exploring") freeze("exploring");
      }} />
      {accent && geometry && <TourEffect
        accent={accent} geometry={geometry} camera={camera} viewport={viewport} flying={flying}
      />}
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
      {props.action?.(() => {
        const now = sample(line, elapsed());
        return { stepId: line.steps[now.index]!.step.stepId, offsetMs: now.offsetMs, ended: now.done || mode === "ended" };
      })}
      <div ref={controls} className="rm-tour-controls">
        <div key={step.stepId + (cues?.caption?.id ?? "")} className="rm-tour-copy" aria-live="polite" aria-atomic="true">
          <div className="rm-tour-context">
            <span>{single && !step.title ? "" : tour.title}</span>
            {timed && <span ref={clock} aria-hidden="true" />}
            {!single && <span>{counter}</span>}
          </div>
          <strong>{step.title || (single ? tour.title : counter)}</strong>
          {step.captions?.length ? (
            <div className="rm-tour-captions">
              <span aria-hidden="true">{step.caption}</span>
              {step.captions.map(caption => <span key={caption.id} aria-hidden="true">{caption.text}</span>)}
              <p>{cues?.caption?.text ?? step.caption}</p>
            </div>
          ) : step.caption && <p>{step.caption}</p>}
        </div>
        {timed ? (
          <input ref={scrub} className="rm-tour-seek" type="range" min={0} max={line.total} step={100}
            aria-label={t("tour.player.seek")} defaultValue={initial}
            onChange={e => moveTo(e.currentTarget.valueAsNumber, false)} />
        ) : <div className="rm-tour-track" aria-hidden="true"><div ref={progress} /></div>}
        <div className="rm-tour-nav">
          <span role="status">{status}</span>
          <IconButton icon="chevron-left" label={t(fragments ? "tour.player.previousCue" : "tour.player.previous")}
            disabled={navIndex === 0} onClick={() => seek(navIndex - 1, mode === "playing")} />
          <Button variant="primary" onClick={toggle} disabled={missing}
            icon={mode === "playing" ? "pause" : "play"}>{action}</Button>
          <IconButton icon="chevron-right" label={t(fragments ? "tour.player.nextCue" : "tour.player.next")} disabled={last}
            onClick={() => seek(navIndex + 1, mode === "playing")} />
          <IconButton icon="close" label={t("tour.player.close")} onClick={onClose} />
        </div>
      </div>
    </dialog>
  );
}
