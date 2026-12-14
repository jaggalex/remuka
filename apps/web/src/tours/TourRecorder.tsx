import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { screenToWorld, type Camera } from "@remo/canvas";
import type { BoardDocument } from "@remo/doc";
import type { Vec2, Widget } from "@remo/model";
import { Button, Select } from "@remo/ui";
import { cameraStore } from "../cameraStore";
import { useI18n, type TranslationKey } from "../i18n";
import type { Tour, TourAccent, TourStep } from "../tourTypes";
import { accentGeometry } from "./accentGeometry";
import { tourCamera, tourFrame, type Viewport } from "./geometry";
import { useTargetLabels } from "./TourTargets";
import { TourEffect } from "./TourEffect";
import { useTourDialog } from "./useTourDialog";
import { elapsed, emptyTake, finish, mark, maxTime, pause, recordedStep, resume, type Take } from "./take";
import { canReveal, regionOf, takeTargets } from "./takeTargets";

interface Props {
  board: BoardDocument;
  step: TourStep;
  tour: Tour;
  widgets: Widget[];
  viewport: Viewport;
  camera: Camera;
  visible: boolean;
  onCancel: () => void;
  onAccept: (step: TourStep) => void;
  onPlay: (tour: Tour) => void;
}

export function TourRecorder(props: Props) {
  const { t } = useI18n();
  const [take, setTake] = useState(emptyTake);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const stop = () => {
      if (document.hidden || !props.visible) {
        const now = performance.now();
        setTake((state) => pause(state, now));
      }
    };
    stop();
    document.addEventListener("visibilitychange", stop);
    return () => document.removeEventListener("visibilitychange", stop);
  }, [props.visible]);
  if (!props.visible) return null;
  if (editing)
    return (
      <aside className="tour-editor is-collapsed">
        <Button onClick={() => setEditing(false)}>{t("tr.back")}</Button>
      </aside>
    );
  return (
    <Stage
      {...props}
      take={take}
      update={setTake}
      editBoard={() => {
        setTake(pause(take, performance.now()));
        setEditing(true);
      }}
    />
  );
}

function Stage({
  step,
  tour,
  board,
  widgets,
  viewport,
  camera,
  onCancel,
  onAccept,
  onPlay,
  take,
  update,
  editBoard,
}: Props & {
  take: Take;
  update: (value: Take) => void;
  editBoard: () => void;
}) {
  const { t } = useI18n();
  const { widgetName } = useTargetLabels(board);
  const { dialog, controls, footer } = useTourDialog();
  const [effect, setEffect] = useState<TourAccent["effect"]>("outline");
  const [region, setRegion] = useState(false);
  const [list, setList] = useState(false);
  const [selected, setSelected] = useState("");
  const [warning, setWarning] = useState<TranslationKey>();
  const [drag, setDrag] = useState<TourAccent["anchor"]>(null);
  const pointer = useRef<{ id: number; start: Vec2; client: Vec2; moved: boolean }>();
  const clock = useRef<HTMLElement>(null);
  const frame = useMemo(() => tourFrame(widgets, step.target), [widgets, step.target]);
  const box = frame?.box;
  const source = step.target.kind === "widget" && board.readWidget(step.target.widgetId);
  const canDraw =
    step.target.kind === "rect" || (source && source.type === "frame" && !source.layout && !source.rotation);
  const targets = useMemo(() => takeTargets(widgets, box), [widgets, box]);
  const destination = frame && tourCamera(frame, viewport, footer);
  const { x, y, zoom } = destination ?? {};
  useLayoutEffect(() => cameraStore.beginTour(), []);
  useLayoutEffect(() => {
    if (x != null && y != null && zoom) cameraStore.set({ x, y, zoom }, "tour");
  }, [x, y, zoom]);
  useEffect(() => {
    const stop = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      e.stopPropagation();
    };
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, []);
  useEffect(() => {
    const tick = () => {
      const now = performance.now();
      const time = elapsed(take, now);
      if (clock.current) clock.current.textContent = (Math.floor(time / 100) / 10).toFixed(1) + " / 120";
      if (time >= maxTime && take.phase === "active") update(finish(take, now));
    };
    tick();
    if (take.phase !== "active") return;
    const id = window.setInterval(tick, 80);
    return () => window.clearInterval(id);
  }, [take, update]);

  const reviewing = take.phase === "review";
  const paused = take.phase === "paused";
  const canPick = !paused && !reviewing && !!box;
  const last = take.marks.at(-1);
  const active = drag ?? last?.anchor;
  const outline = active && box && accentGeometry(active, widgets, box);
  const next = recordedStep(step, take, false, ({ anchor }) =>
    anchor?.kind === "widget" ? !!targets.allowed(anchor.widgetId) : !!canDraw,
  );
  const over = next.durationMs! > take.elapsed;
  const missing = next.accents?.some((cue) => !cue.anchor);
  const world = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return screenToWorld(
      camera,
      { ...viewport, x: 0, y: 0 },
      { x: e.clientX - rect.left, y: e.clientY - rect.top },
    );
  };
  function choose(anchor: TourAccent["anchor"]) {
    if (!canPick || document.hidden) return;
    if (!anchor) return setWarning("tr.bad");
    const widget = anchor.kind === "widget" ? targets.allowed(anchor.widgetId) : null;
    if (anchor.kind === "widget" && !widget) return setWarning("tr.bad");
    if (effect === "reveal" && (!widget || !canReveal(widget, take.marks, targets.byId)))
      return setWarning("tr.cannotReveal");
    setWarning(undefined);
    setRegion(false);
    update(mark(take, performance.now(), anchor, effect));
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const down = pointer.current;
    if (!down || e.pointerId !== down.id || !canPick || !box) return;
    pointer.current = undefined;
    setDrag(null);
    if (controls.current?.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
    const end = world(e);
    if (region && canDraw) {
      if (Math.min(Math.abs(e.clientX - down.client.x), Math.abs(e.clientY - down.client.y)) < 5) return;
      return choose(regionOf(down.start, end, box));
    }
    if (region || down.moved || Math.hypot(e.clientX - down.client.x, e.clientY - down.client.y) > 8) return;
    const hit = targets.hit(end, (e.pointerType === "touch" ? 12 : 7) / camera.zoom);
    choose(hit ? { kind: "widget", widgetId: hit.id } : null);
  }
  const options = list
    ? widgets.filter((w) => targets.allowed(w.id)).map((w) => ({ value: w.id, label: widgetName(w) }))
    : [];
  const choice = options.find((o) => o.value === selected)?.value ?? options[0]?.value;
  const effects: TourAccent["effect"][] = ["outline", "dim", "blur", "reveal"];
  const note = !frame
    ? "tr.repair"
    : missing
      ? "tr.missing"
      : (warning ?? (take.notice ? (`tr.${take.notice}` as const) : null));
  return (
    <dialog
      ref={dialog}
      className="rm-tour-player rm-recorder"
      data-timed="true"
      data-state={take.phase}
      data-count={take.marks.length}
      aria-label={t("tr.record")}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <div
        className="rm-tour-surface"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || !canPick) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer.current = {
            id: e.pointerId,
            start: world(e),
            client: { x: e.clientX, y: e.clientY },
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const down = pointer.current;
          if (!down || down.id !== e.pointerId) return;
          if (Math.hypot(e.clientX - down.client.x, e.clientY - down.client.y) > 8) down.moved = true;
          if (region && box) setDrag(regionOf(down.start, world(e), box));
        }}
        onPointerUp={release}
        onLostPointerCapture={() => {
          pointer.current = undefined;
          setDrag(null);
        }}
      />
      {outline && (
        <TourEffect
          accent={{ id: "preview", effect: "outline", anchor: active, startMs: 0, endMs: 1 }}
          geometry={outline}
          camera={camera}
          viewport={viewport}
          flying={false}
        />
      )}
      <div className="rm-tour-controls tr-controls" ref={controls}>
        <div className="ta-strip">
          <strong>
            {reviewing
              ? t("tr.old", { old: step.seconds, now: take.elapsed / 1000 })
              : paused
                ? t("tour.player.paused")
                : t("tr.record")}
          </strong>
          {!reviewing && (
            <span>
              <b ref={clock} /> {t("tr.count", { n: take.marks.length })}
            </span>
          )}
        </div>
        <div role="status">
          {note
            ? t(note)
            : reviewing
              ? t(step.accents?.length || step.captions?.length ? "tr.keep" : "tr.review")
              : region
                ? t("tr.drag")
                : paused
                  ? t("tour.player.paused")
                  : t(take.marks.length ? "tr.active" : "tr.ready")}
        </div>
        {reviewing ? (
          <>
            {over && <strong>{t("tr.over")}</strong>}
            <div className="ta-strip">
              <Button size="compact" variant="ghost" onClick={onCancel}>
                {t("ta.cancel")}
              </Button>
              <Button
                size="compact"
                icon="play"
                disabled={!frame}
                onClick={() => onPlay({ ...tour, schema: 2, order: [step.stepId], byId: { [step.stepId]: next } })}
              >
                {t("tr.see")}
              </Button>
              {over && (
                <Button
                  size="compact"
                  variant="ghost-danger"
                  onClick={() =>
                    onAccept({ ...next, captions: [], durationMs: take.elapsed, seconds: take.elapsed / 1000 })
                  }
                >
                  {t("tr.clear")}
                </Button>
              )}
              <Button size="compact" variant="primary" onClick={() => onAccept(next)}>
                {over ? t("tr.extend", { s: next.seconds }) : t("tr.accept")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="ta-strip">
              <Select
                label={t("tr.effect")}
                size="compact"
                value={effect}
                options={effects.map((value) => ({ value, label: t(`ta.fx.${value}`) }))}
                onChange={(e) => {
                  setEffect(e.target.value as TourAccent["effect"]);
                  setWarning(undefined);
                  setRegion(false);
                }}
              />
              {canDraw && effect !== "reveal" && (
                <Button
                  size="compact"
                  aria-pressed={region}
                  disabled={!canPick}
                  variant={region ? "primary" : "ghost"}
                  onClick={() => {
                    setRegion(!region);
                    setList(false);
                    setWarning(undefined);
                  }}
                >
                  {t("tr.region")}
                </Button>
              )}
              <Button
                size="compact"
                variant="ghost"
                disabled={!canPick}
                aria-pressed={list}
                onClick={() => {
                  setList(!list);
                  setRegion(false);
                }}
              >
                {t("tr.objects")}
              </Button>
            </div>
            {list && (
              <div className="ta-strip">
                <Select
                  label={t("tr.target")}
                  value={choice ?? ""}
                  size="compact"
                  options={options}
                  onChange={(e) => setSelected(e.target.value)}
                />
                <Button
                  size="compact"
                  disabled={!canPick || !choice}
                  onClick={() => choice && choose({ kind: "widget", widgetId: choice })}
                >
                  {t("tr.choose")}
                </Button>
              </div>
            )}
            <div className="ta-strip tr-actions">
              <Button size="compact" variant="ghost" onClick={onCancel}>
                {t("ta.cancel")}
              </Button>
              <Button size="compact" variant="ghost" onClick={editBoard}>
                {t("tr.board")}
              </Button>
              {last && (
                <Button size="compact" onClick={() => update((paused ? resume : pause)(take, performance.now()))}>
                  {t(paused ? "tour.player.resume" : "tour.player.pause")}
                </Button>
              )}
              <Button
                size="compact"
                variant="primary"
                onClick={() => (last ? update(finish(take, performance.now())) : onCancel())}
              >
                {t("tr.finish")}
              </Button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
