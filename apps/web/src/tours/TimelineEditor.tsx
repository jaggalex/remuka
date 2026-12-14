import { useState, useMemo, useRef, useLayoutEffect, useEffect } from "react";
import { screenToWorld } from "@remo/canvas";
import { Button, Input, Select, Textarea, Checkbox } from "@remo/ui";
import { cameraStore } from "../cameraStore";
import { useI18n, type TranslationKey } from "../i18n";
import type { Tour, TourAccent, TourCaption } from "../tourTypes";
import type { TourEditorProps } from "./TourEditor";
import { useTourDialog } from "./useTourDialog";
import { useTargetLabels } from "./TourTargets";
import { tourFrame, tourCamera } from "./geometry";
import { takeTargets } from "./takeTargets";
import { TimelineTracks } from "./TimelineTracks";
import { TourEffect, blurAvailable } from "./TourEffect";
import { accentGeometry } from "./accentGeometry";
import { timeline, sample } from "./timeline";
import { writeTour } from "./tourWire";
import {
  type Clip,
  type History,
  type EditingStep,
  type Repair,
  tracks,
  ms,
  trackOf,
  findClip,
  changeStep,
  remember,
  travel,
  retime,
  problem,
  range,
  partner,
  removeClip,
  splitCaption,
  repair,
  freeRange,
} from "./montage";

interface Props extends Pick<TourEditorProps, "camera" | "viewport" | "widgets" | "board" | "onPlay" | "visible"> {
  tour: Tour;
  index: number;
  history?: History;
  close: (history?: History) => void;
}
export function TimelineEditor(props: Props) {
  const [history, set] = useState<History>(() => {
    if (props.history?.current.tour === props.tour) return props.history;
    const s = tracks(props.tour.byId[props.tour.order[props.index]!]!);
    const first = s.accents[0] ?? s.captions[0];
    return { past: [], current: { tour: props.tour, id: first?.id ?? "", at: first?.startMs ?? 0 }, future: [] };
  });
  const [review, setReview] = useState<Repair>();
  const [zoom, setZoom] = useState(1);
  if (!props.visible) return null;
  return (
    <Studio
      {...props}
      history={history}
      set={set}
      review={review}
      setReview={setReview}
      zoom={zoom}
      setZoom={setZoom}
    />
  );
}

function Studio({
  tour: original,
  index,
  history,
  set,
  review,
  setReview,
  close,
  widgets,
  board,
  viewport,
  camera,
  onPlay,
  zoom,
  setZoom,
}: Props & {
  history: History;
  set: (h: History) => void;
  review?: Repair;
  setReview: (r?: Repair) => void;
  zoom: number;
  setZoom: (n: number) => void;
}) {
  const { t } = useI18n();
  const { widgetName } = useTargetLabels(board);
  const { dialog, controls, footer } = useTourDialog();
  const side = useRef<HTMLElement>(null);
  const [panel, setPanel] = useState({ width: 0, height: 0 });
  const [error, warn] = useState<TranslationKey>();
  const [pick, setPick] = useState("");
  const [pendingField, setPendingField] = useState<"range" | "length">();
  const [discard, setDiscard] = useState(false);
  useLayoutEffect(() => {
    if (controls.current) controls.current.inert = !!review || discard;
  }, [controls, review, discard]);
  const typing = useRef("");
  const { tour, id, at } = history.current;
  const step = tracks(tour.byId[tour.order[index]!]!);
  const clip = findClip(step, id);
  const linked = clip && partner(step, clip);
  const frame = tourFrame(widgets, step.target);
  const targets = useMemo(
    () => takeTargets(widgets, tourFrame(widgets, step.target)?.box),
    [widgets, step.target],
  );
  const available = useMemo(() => widgets.filter((w) => targets.allowed(w.id)), [widgets, targets]);
  const options = available.map((w) => ({ value: w.id, label: widgetName(w) }));
  const frames = widgets
    .filter((w) => w.type === "frame" && !w.layout)
    .map((w) => ({ value: w.id, label: widgetName(w) }));
  const [frameId, setFrameId] = useState("");
  const selected = options.find((o) => o.value === pick)?.value ?? options[0]?.value;
  const replacement = frames.filter((o) => step.target.kind !== "widget" || o.value !== step.target.widgetId);
  const newFrame = replacement.find((o) => o.value === frameId)?.value ?? replacement[0]?.value;

  const [gap, setGap] = useState(false);
  const label = (c: Clip) => {
    if ("text" in c) return c.text || t("tm.new");
    if (c.anchor?.kind === "region") return t("ta.rect");
    const w = c.anchor && targets.byId.get(c.anchor.widgetId);
    return w ? widgetName(w) : t("ta.missing");
  };
  const bytes = useMemo(() => new TextEncoder().encode(JSON.stringify(writeTour(tour))).length, [tour]);
  const offset = tour.order.slice(0, index).reduce((n, key) => n + ms(tour.byId[key]!), 0);
  useLayoutEffect(() => cameraStore.beginTour(), []);
  useLayoutEffect(() => {
    const node = side.current!;
    const measure = () => {
      const r = node.getBoundingClientRect();
      const stacked = r.width >= viewport.width - 1;
      setPanel({ width: stacked ? 0 : r.width, height: stacked ? r.height : 0 });
    };
    const obs = new ResizeObserver(measure);
    obs.observe(node);
    measure();
    return () => obs.disconnect();
  }, [viewport.width]);
  const fit =
    frame &&
    tourCamera(
      frame,
      { width: Math.max(1, viewport.width - panel.width), height: viewport.height },
      footer + panel.height,
    );
  const { x, y, zoom: scale } = fit ?? {};
  useLayoutEffect(() => {
    if (x != null && y != null && scale)
      cameraStore.set({ x: x + panel.width / (2 * scale), y, zoom: scale }, "tour");
  }, [x, y, scale, panel.width]);
  const line = useMemo(() => timeline({ ...tour, order: [step.stepId] }), [tour, step.stepId]);
  const sampled = sample(line, at).cues;
  const active = sampled?.accent;
  const geo = active && frame && accentGeometry(active.anchor, widgets, frame.box);
  function chooseClip(time: number, nextId: string) {
    if (review || discard) return;
    if (pendingField && id !== nextId) {
      warn("tm.pending");
      return;
    }
    seek(time, nextId);
  }
  function reset() {
    setReview();
    warn(undefined);
    setDiscard(false);
    typing.current = "";
  }
  function seek(time: number, nextId = id) {
    reset();
    set({ ...history, current: { tour, id: nextId, at: Math.min(Math.max(time, 0), step.durationMs) } });
  }
  function undo(redo: boolean) {
    setPendingField(undefined);
    reset();
    set(travel(history, redo));
  }
  function commit(next: Tour, nextId: string, time: number, merge = false, from?: "range" | "length") {
    if (pendingField && pendingField !== from) {
      warn("tm.pending");
      return;
    }
    for (const key of next.order) {
      if (next.byId[key] === tour.byId[key]) continue;
      const reason = problem(tracks(next.byId[key]!), targets.byId);
      if (reason) {
        warn(reason);
        return;
      }
    }
    reset();
    setPendingField(undefined);
    const s = next.byId[next.order[index]!]!;
    set(remember(history, { tour: next, id: nextId, at: Math.min(time, ms(s)) }, merge));
  }
  function edit(s: EditingStep, nextId = id, time = at, merge = false) {
    commit(changeStep(tour, s), nextId, time, merge);
  }
  function addAccent(widgetId?: string) {
    if (!widgetId || !targets.allowed(widgetId)) return warn("tr.bad");
    const slot = freeRange(step, "accents", at);
    if (!slot) return warn("tm.overlap");
    const cue: TourAccent = {
      ...slot,
      id: crypto.randomUUID(),
      effect: "outline",
      anchor: { kind: "widget", widgetId },
    };
    edit({ ...step, accents: [...step.accents, cue] }, cue.id, slot.startMs);
  }
  function addCaption(a?: TourAccent) {
    const slot = a ? range(a) : freeRange(step, "captions", at);
    if (!slot) return warn("tm.overlap");
    const c: TourCaption = { ...slot, id: crypto.randomUUID(), text: "", ...(a ? { linkedAccentId: a.id } : {}) };
    edit({ ...step, captions: [...step.captions, c] }, c.id, c.startMs);
  }
  const empty = step.captions.find((c) => !c.text.trim());
  function done() {
    if (pendingField) {
      warn("tm.pending");
      return;
    }
    if (empty) {
      seek(empty.startMs, empty.id);
      warn("tm.empty");
      return;
    }
    close(history);
  }
  function exit() {
    if (review || discard) {
      reset();
      return;
    }
    if (tour !== original || pendingField) {
      setPendingField(undefined);
      setDiscard(true);
    } else close();
  }
  function preview(next: Tour, time: number) {
    if (pendingField) {
      warn("tm.pending");
      return;
    }
    onPlay(next, next.order[index], time, true);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      // Keep shortcuts local even with a clip focused and a board selection behind it.
      e.stopPropagation();
      if (review || discard) return;
      const el = e.target as HTMLElement;
      if (el.closest("input,textarea,select,[contenteditable=true]")) return;
      if (e.key === " " && el.closest("button")) return;
      if (e.key === " ") preview(tour, at);
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") seek(at + (e.key === "ArrowLeft" ? -100 : 100));
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") undo(e.shiftKey);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  const blank = step.captions.find(
    (c) => c.startMs === clip?.startMs && c.endMs === clip?.endMs && !c.linkedAccentId,
  );
  const match = step.accents.find((c) => c.startMs === clip?.startMs && c.endMs === clip?.endMs);
  const accent = clip && "anchor" in clip ? clip : null;
  const caption = clip && "text" in clip ? clip : null;
  const siblings = clip ? step[trackOf(clip)] : [];
  const position = siblings.findIndex((c) => c.id === id);
  const other = siblings[position + 1] ?? siblings[position - 1];
  const repeated = accent?.anchor?.kind === "widget" ? accent.anchor.widgetId : null;
  const count = repeated
    ? tour.order.reduce(
        (n, key) =>
          n +
          (tour.byId[key]!.accents ?? []).filter(
            (a) => a.anchor?.kind === "widget" && a.anchor.widgetId === repeated,
          ).length,
        0,
      )
    : 0;
  const fallback = accent?.effect === "blur" && !blurAvailable();
  const issue = error ?? (fallback ? "tm.fallback" : bytes > 250 * 1024 ? "tm.near" : undefined);
  const effects: TourAccent["effect"][] = ["outline", "dim", "blur", "reveal"];
  return (
    <dialog
      ref={dialog}
      className="rm-tour-player tm"
      aria-label={t("tm.open")}
      onCancel={(e) => {
        e.preventDefault();
        exit();
      }}
    >
      <div
        className="rm-tour-surface"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const w = targets.hit(
            screenToWorld(camera, { ...viewport, x: 0, y: 0 }, { x: e.clientX - r.left, y: e.clientY - r.top }),
            9 / camera.zoom,
          );
          if (!w) return;
          setPick(w.id);
        }}
      />
      {active && geo && (
        <TourEffect accent={active} geometry={geo} camera={camera} viewport={viewport} flying={false} />
      )}
      <div className="tm-header tm-row">
        <strong>{t("tm.open")}</strong>
        <span>{t("tm.offset", { n: index + 1, s: offset / 1000 })}</span>
        <Button size="compact" variant="ghost" onClick={exit}>
          {t("ta.cancel")}
        </Button>
        <Button size="compact" variant="primary" onClick={done} disabled={!!review || discard}>
          {t("tm.done")}
        </Button>
      </div>
      <aside
        onChangeCapture={(e) => {
          const input = e.target;
          if (!(input instanceof HTMLInputElement) || input.type !== "number") return;
          const form = input.form;
          if (!form) return;
          const changed = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="number"]')).some(
            (el) => el.value !== el.dataset.original,
          );
          setPendingField(changed ? (form.classList.contains("tm-fields") ? "range" : "length") : undefined);
          warn(undefined);
        }}
        ref={side}
        className="tm-properties"
        style={{ bottom: footer }}
      >
        {issue && <div role="alert">{t(issue, { n: Math.max(0, Math.floor((256 * 1024 - bytes) / 1024)) })}</div>}
        {discard ? (
          <>
            <strong>{t("tm.confirm")}</strong>
            <Button onClick={() => close()}>{t("tm.cancel")}</Button>
            <Button onClick={reset}>{t("ta.cancel")}</Button>
          </>
        ) : review ? (
          <>
            <strong>{t("tm.affected", { steps: review.affected.join(", "), count: review.missing })}</strong>
            {review.tour.order[index] !== step.stepId && <p>{t("tm.frameNote")}</p>}
            {review.affected.map((n) => (
              <Button
                key={n}
                size="compact"
                icon="play"
                onClick={() => onPlay(review.tour, review.tour.order[n - 1], n === index + 1 ? at : 0)}
              >
                {t("tm.check")} · {n}
              </Button>
            ))}
            <Button variant="primary" onClick={() => commit(review.tour, "", at)}>
              {t("tm.accept")}
            </Button>
            <Button onClick={reset}>{t("ta.cancel")}</Button>
          </>
        ) : (
          <>
            {!clip && <p>{t("tm.tip")}</p>}
            {options.length > 0 && step.target.kind !== "cell" && (
              <Select
                label={t("tr.target")}
                size="compact"
                options={options}
                value={selected}
                onChange={(e) => setPick(e.target.value)}
              />
            )}
            <div className="tm-row">
              {step.target.kind !== "cell" && (
                <Button size="compact" disabled={!selected} onClick={() => addAccent(selected)}>
                  {t("tm.addA")}
                </Button>
              )}
              <Button size="compact" onClick={() => addCaption()}>
                {t("tm.addC")}
              </Button>
            </div>
            {clip && (
              <>
                <strong>
                  {t(trackOf(clip) === "accents" ? "tm.accents" : "tm.captions")} ·{" "}
                  {t("ta.duration", { s: clip.startMs / 1000 })}
                </strong>
                {caption && (
                  <Textarea
                    disabled={!!pendingField}
                    key={caption.id}
                    autoFocus={!caption.text}
                    label={t("tm.text")}
                    rows={3}
                    maxLength={240}
                    value={caption.text}
                    onBlur={() => {
                      typing.current = "";
                    }}
                    onChange={(e) => {
                      edit(
                        {
                          ...step,
                          captions: step.captions.map((c) => (c.id === id ? { ...c, text: e.target.value } : c)),
                        },
                        id,
                        at,
                        typing.current === id,
                      );
                      typing.current = id;
                    }}
                  />
                )}
                {accent && (
                  <>
                    <strong>{label(accent)}</strong>
                    <Select
                      label={t("tr.effect")}
                      size="compact"
                      value={accent.effect}
                      options={effects
                        .filter(
                          (value) =>
                            value !== "reveal" ||
                            (accent.anchor?.kind === "widget" &&
                              targets.byId.get(accent.anchor.widgetId)?.type !== "frame"),
                        )
                        .map((value) => ({ value, label: t(`ta.fx.${value}`) }))}
                      onChange={(e) =>
                        edit({
                          ...step,
                          accents: step.accents.map((c) =>
                            c.id === id ? { ...c, effect: e.target.value as TourAccent["effect"] } : c,
                          ),
                        })
                      }
                    />
                    {selected && selected !== repeated && (
                      <Button
                        size="compact"
                        onClick={() =>
                          pendingField
                            ? warn("tm.pending")
                            : setReview(repair(tour, index, widgets, selected, accent))
                        }
                      >
                        {t("tm.replace")}
                      </Button>
                    )}
                    {count > 1 && selected && selected !== repeated && (
                      <Button
                        size="compact"
                        onClick={() =>
                          pendingField
                            ? warn("tm.pending")
                            : setReview(repair(tour, index, widgets, selected, accent, true))
                        }
                      >
                        {t("tm.replaceAll")} ({count})
                      </Button>
                    )}
                  </>
                )}
                {linked ? (
                  <>
                    <span>{t("tm.linkHint")}</span>
                    <Button
                      size="compact"
                      onClick={() =>
                        edit({
                          ...step,
                          captions: step.captions.map((c) => {
                            if (c.id !== id && c.id !== linked.id) return c;
                            const { linkedAccentId: _id, ...rest } = c;
                            return rest;
                          }),
                        })
                      }
                    >
                      {t("tm.unlink")}
                    </Button>
                  </>
                ) : accent && !blank ? (
                  <Button size="compact" onClick={() => addCaption(accent)}>
                    {t("tm.paired")}
                  </Button>
                ) : match && blank ? (
                  <Button
                    size="compact"
                    onClick={() =>
                      edit({
                        ...step,
                        captions: step.captions.map((c) => (c === blank ? { ...c, linkedAccentId: match.id } : c)),
                      })
                    }
                  >
                    {t("tm.attach")}
                  </Button>
                ) : null}
                <TimeFields
                  disabled={pendingField === "length"}
                  key={id + "-" + clip.startMs + "-" + clip.endMs}
                  clip={clip}
                  gap={gap}
                  setGap={setGap}
                  apply={(startMs, endMs) =>
                    commit(
                      changeStep(tour, retime(step, clip, { startMs, endMs }, !gap)),
                      id,
                      startMs,
                      false,
                      "range",
                    )
                  }
                />
                <Button
                  size="compact"
                  onClick={() => edit(retime(step, clip, { startMs: at, endMs: at + clip.endMs - clip.startMs }))}
                >
                  {t("tm.move")}
                </Button>
                {other && (
                  <Button
                    size="compact"
                    onClick={() => edit(retime(step, clip, other, false, other), id, other.startMs)}
                  >
                    {t("tm.swap")}
                  </Button>
                )}
                {caption && (
                  <Button
                    size="compact"
                    onClick={() => {
                      const { next, second } = splitCaption(step, caption, at);
                      edit(next, second.id, at);
                    }}
                  >
                    {t(linked ? "tm.splitLinked" : "tm.split")}
                  </Button>
                )}
                <Button variant="ghost-danger" size="compact" onClick={() => edit(removeClip(step, id), "")}>
                  {t("tm.remove")}
                </Button>
              </>
            )}
            <Length
              disabled={pendingField === "range"}
              key={step.durationMs}
              value={step.durationMs}
              apply={(durationMs) => commit(changeStep(tour, { ...step, durationMs }), id, at, false, "length")}
            />
            {newFrame && (
              <>
                <Select
                  size="compact"
                  label={t("tm.replaceStep")}
                  options={replacement}
                  value={newFrame}
                  onChange={(e) => setFrameId(e.target.value)}
                />
                <Button
                  size="compact"
                  onClick={() =>
                    pendingField ? warn("tm.pending") : setReview(repair(tour, index, widgets, newFrame))
                  }
                >
                  {t("tm.replaceStep")}
                </Button>
              </>
            )}
          </>
        )}
      </aside>
      <div ref={controls} className="tm-controls">
        <div className="tm-row tm-transport">
          <Button size="compact" icon="play" onClick={() => preview(tour, at)}>
            {t("tm.play")}
          </Button>
          <Button
            aria-label={t("tm.undo")}
            className="tm-short"
            icon="undo"
            size="compact"
            disabled={!history.past.length}
            onClick={() => undo(false)}
          >
            {t("tm.undo")}
          </Button>
          <Button
            aria-label={t("tm.redo")}
            className="tm-short"
            icon="redo"
            size="compact"
            disabled={!history.future.length}
            onClick={() => undo(true)}
          >
            {t("tm.redo")}
          </Button>
          <span className="tm-caption">{sampled?.caption?.text ?? step.caption}</span>
        </div>
        <TimelineTracks
          step={step}
          at={at}
          id={id}
          label={label}
          seek={(time, nextId = id) => chooseClip(time, nextId)}
          edit={edit}
          zoom={zoom}
          setZoom={setZoom}
        />
      </div>
    </dialog>
  );
}

function TimeFields({
  disabled,
  clip,
  gap,
  setGap,
  apply,
}: {
  disabled: boolean;
  clip: Clip;
  gap: boolean;
  setGap: (v: boolean) => void;
  apply: (a: number, b: number) => void;
}) {
  const { t } = useI18n();
  const [a, setA] = useState(String(clip.startMs / 1000)),
    [b, setB] = useState(String(clip.endMs / 1000));
  return (
    <form
      className="tm-fields"
      onSubmit={(e) => {
        e.preventDefault();
        apply(Math.round(Number(a) * 1000), Math.round(Number(b) * 1000));
      }}
    >
      <Input
        required
        type="number"
        size="compact"
        disabled={disabled}
        data-original={clip.startMs / 1000}
        label={t("tm.start")}
        min={0}
        step={0.1}
        value={a}
        onChange={(e) => setA(e.target.value)}
      />
      <Input
        required
        type="number"
        size="compact"
        disabled={disabled}
        data-original={clip.endMs / 1000}
        label={t("tm.end")}
        min={0}
        step={0.1}
        value={b}
        onChange={(e) => setB(e.target.value)}
      />
      <Checkbox checked={gap} label={t("tm.gap")} onChange={(e) => setGap(e.target.checked)} />
      <Button type="submit" disabled={disabled} size="compact">
        {t("tm.apply")}
      </Button>
    </form>
  );
}
function Length({ disabled, value, apply }: { disabled: boolean; value: number; apply: (v: number) => void }) {
  const { t } = useI18n();
  const [s, setS] = useState(String(value / 1000));
  return (
    <form
      className="tm-row"
      onSubmit={(e) => {
        e.preventDefault();
        apply(Math.round(Number(s) * 1000));
      }}
    >
      <Input
        size="compact"
        type="number"
        disabled={disabled}
        data-original={value / 1000}
        label={t("tm.duration")}
        required
        min={1}
        max={120}
        step={0.1}
        value={s}
        onChange={(e) => setS(e.target.value)}
      />
      <Button type="submit" disabled={disabled} size="compact">
        {t("tm.apply")}
      </Button>
    </form>
  );
}
