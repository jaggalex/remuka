import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@remo/ui";
import { useI18n } from "../i18n";
import { snap, retime, type EditingStep, type Clip } from "./montage";

interface Props {
  zoom: number;
  setZoom: (n: number) => void;
  step: EditingStep;
  at: number;
  id: string;
  label: (c: Clip) => string;
  seek: (time: number, id?: string) => void;
  edit: (next: EditingStep, id: string, at: number) => void;
}
type Edge = "start" | "end" | "move";
export function TimelineTracks({ step, at, id, label, seek, edit, zoom, setZoom }: Props) {
  const { t } = useI18n();
  const [trial, setTrial] = useState<EditingStep>();
  const duration = step.durationMs;
  const percent = (value: number) => (value * 100) / duration + "%";
  // Place labels exactly on the 100ms grid even for very short or zoomed steps.
  const tick =
    [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 30000].find((n) => n >= duration / (5 * zoom)) ?? 30000;
  const pan = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pan.current;
    if (!el || zoom === 1) return;
    const x = (el.scrollWidth * at) / duration;
    if (x < el.scrollLeft || x >= el.scrollLeft + el.clientWidth) el.scrollLeft = x - el.clientWidth / 2;
  }, [at, duration, zoom]);
  const drag = useRef<{ clip: Clip; edge: Edge; x: number; px: number; pointer: number }>();
  const cancel = useCallback(() => {
    drag.current = undefined;
    setTrial(undefined);
  }, []);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && drag.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      }
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [cancel]);
  function begin(e: PointerEvent<HTMLButtonElement>, clip: Clip) {
    if (!e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const edge = (e.target as HTMLElement).dataset.edge as Edge | undefined;
    drag.current = {
      clip,
      edge: edge ?? "move",
      x: e.clientX,
      px: e.currentTarget.parentElement!.getBoundingClientRect().width,
      pointer: e.pointerId,
    };
  }
  function proposal(e: PointerEvent) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer || Math.abs(e.clientX - d.x) < 3) return;
    const { clip, edge } = d;
    const delta = snap(((e.clientX - d.x) * duration) / d.px);
    const startMs = clip.startMs + (edge === "end" ? 0 : delta);
    const endMs = clip.endMs + (edge === "start" ? 0 : delta);
    if (startMs < 0 || endMs > duration || endMs - startMs < 300) return;
    return { next: retime(step, clip, { startMs, endMs }, edge !== "move"), startMs };
  }
  function release(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const result = proposal(e);
    cancel();
    if (result) edit(result.next, d.clip.id, result.startMs);
    else seek(d.clip.startMs, d.clip.id);
  }
  function scale(n: number) {
    setZoom(n);
    requestAnimationFrame(() => {
      const el = pan.current;
      if (el) el.scrollLeft = (el.scrollWidth * at) / duration - el.clientWidth / 2;
    });
  }
  return (
    <div className="tm-tracks">
      <div className="tm-row">
        <strong>
          {t("ta.duration", { s: at / 1000 })} / {t("ta.duration", { s: duration / 1000 })}
        </strong>
        <Button size="compact" aria-label={t("tm.zoomOut")} disabled={zoom === 1} onClick={() => scale(zoom / 2)}>
          −
        </Button>
        <span>{zoom}×</span>
        <Button size="compact" aria-label={t("tm.zoomIn")} disabled={zoom === 16} onClick={() => scale(zoom * 2)}>
          +
        </Button>
        <input
          aria-label={t("tm.time")}
          type="range"
          min={0}
          max={duration}
          step={100}
          value={at}
          onChange={(e) => seek(e.currentTarget.valueAsNumber)}
        />
      </div>
      <div className="tm-lanes">
        <div className="tm-labels">
          <span>{t("tm.accents")}</span>
          <span>{t("tm.captions")}</span>
        </div>
        <div className="tm-scroll" ref={pan}>
          <div className="tm-ruler" style={{ width: zoom * 100 + "%" }}>
            <div className="tm-ticks" aria-hidden="true">
              {Array.from({ length: Math.ceil(duration / tick) }, (_, i) => (
                <span style={{ left: percent(i * tick) }} key={i}>
                  {(i * tick) / 1000}
                </span>
              ))}
            </div>
            {(["accents", "captions"] as const).map((track) => (
              <div
                key={track}
                className="tm-lane"
                data-track={track}
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    const r = e.currentTarget.getBoundingClientRect();
                    seek(snap(((e.clientX - r.left) / r.width) * duration), "");
                  }
                }}
              >
                {step[track].map((c) => {
                  const shown = trial?.[track].find((a) => a.id === c.id) ?? c;
                  const title = label(c) + " · " + shown.startMs / 1000 + " – " + shown.endMs / 1000;
                  return (
                    <Button
                      key={c.id}
                      variant="ghost"
                      className="tm-clip"
                      selected={id === c.id}
                      type="button"
                      aria-label={title}
                      title={title}
                      style={{ left: percent(shown.startMs), width: percent(shown.endMs - shown.startMs) }}
                      onPointerDown={(e) => begin(e, c)}
                      onPointerMove={(e) => {
                        if (drag.current) setTrial(proposal(e)?.next);
                      }}
                      onPointerCancel={cancel}
                      onLostPointerCapture={cancel}
                      onPointerUp={release}
                      onClick={(e) => {
                        if (!e.detail) seek(c.startMs, c.id);
                      }}
                    >
                      <i data-edge="start" />
                      <span>{label(c)}</span>
                      <i data-edge="end" />
                    </Button>
                  );
                })}
              </div>
            ))}
            <div className="tm-cursor" style={{ left: percent(at) }} />
          </div>
        </div>
      </div>
    </div>
  );
}
