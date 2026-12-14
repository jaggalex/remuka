import type { Tour, TourStep, TourAccent, TourCaption } from "../tourTypes";
import type { Widget } from "@remo/model";
import { replaceStep } from "./authorDraft";
import { takeTargets, canReveal } from "./takeTargets";
import { tourFrame } from "./geometry";

export type Clip = TourAccent | TourCaption;
export type Track = "accents" | "captions";
export type EditingStep = TourStep & { accents: TourAccent[]; captions: TourCaption[]; durationMs: number };
export const trackOf = (clip: Clip): Track => ("anchor" in clip ? "accents" : "captions");
export const ms = (step: TourStep) => step.durationMs ?? Math.round(step.seconds * 1000);
export function tracks(step: TourStep): EditingStep {
  return { ...step, durationMs: ms(step), accents: step.accents ?? [], captions: step.captions ?? [] };
}
export function findClip(s: EditingStep, id: string) {
  return s.accents.find((c) => c.id === id) ?? s.captions.find((c) => c.id === id);
}
export const snap = (value: number) => Math.round(value / 100) * 100;
const order = (a: Clip, b: Clip) => a.startMs - b.startMs;
export function problem(s: EditingStep, byId: ReadonlyMap<string, Widget>) {
  if (!Number.isInteger(s.durationMs) || s.durationMs % 100 || s.durationMs < 1000 || s.durationMs > 120000)
    return "tm.durationError";
  for (const lane of [s.accents, s.captions]) {
    if (lane.length > 40) return "tm.full";
    let end = 0;
    for (const c of lane) {
      if (
        !Number.isInteger(c.startMs) ||
        !Number.isInteger(c.endMs) ||
        c.startMs % 100 ||
        c.endMs % 100 ||
        c.startMs < 0 ||
        c.endMs - c.startMs < 300
      )
        return "tm.short";
      if (c.endMs > s.durationMs) return "tm.over";
      if (c.startMs < end) return "tm.overlap";
      end = c.endMs;
    }
  }
  for (const c of s.captions) {
    if (!c.linkedAccentId) continue;
    const a = s.accents.find((x) => x.id === c.linkedAccentId);
    if (!a || a.startMs !== c.startMs || a.endMs !== c.endMs) return "tm.linkError";
  }
  for (const [i, c] of s.accents.entries()) {
    if (c.effect !== "reveal" || c.anchor?.kind !== "widget") continue;
    const w = byId.get(c.anchor.widgetId);
    if (w && !canReveal(w, s.accents.slice(0, i), byId)) return "tr.cannotReveal";
  }
  return null;
}
export function changeStep(tour: Tour, step: EditingStep): Tour {
  const copy = {
    ...step,
    seconds: step.durationMs / 1000,
    accents: [...step.accents].sort(order),
    captions: [...step.captions].sort(order),
  };
  return { ...tour, schema: 2, byId: { ...tour.byId, [step.stepId]: copy } };
}
export function freeRange(step: EditingStep, lane: Track, time: number) {
  let start = 0;
  const gaps = [];
  for (const c of [...step[lane], { startMs: step.durationMs, endMs: step.durationMs }]) {
    if (c.startMs - start >= 300) gaps.push({ start, end: c.startMs });
    start = c.endMs;
  }
  const gap = gaps.find((g) => g.end >= time + 300) ?? gaps[0];
  if (!gap) return null;
  const startMs = gap.end >= time + 300 ? Math.max(gap.start, time) : gap.start;
  return { startMs, endMs: Math.min(gap.end, startMs + 2000) };
}
type Range = Pick<Clip, "startMs" | "endMs">;
export function range(c: Range): Range {
  return { startMs: c.startMs, endMs: c.endMs };
}
export function partner(step: EditingStep, c: Clip) {
  return "anchor" in c
    ? step.captions.find((x) => x.linkedAccentId === c.id)
    : step.accents.find((x) => x.id === c.linkedAccentId);
}
// Work on a private copy. A shared cut affects only touching neighbours, never a distant clip.
export function retime(step: EditingStep, clip: Clip, to: Range, shared = false, swap?: Clip) {
  const next = structuredClone(step);
  const set = (c: Clip, value: Range) => {
    const other = partner(next, c);
    Object.assign(findClip(next, c.id)!, range(value));
    if (other) Object.assign(other, range(value));
  };
  if (swap) set(swap, clip);
  if (shared && !swap) {
    const linked = partner(step, clip);
    for (const source of linked ? [clip, linked] : [clip]) {
      for (const c of step[trackOf(source)]) {
        if (c.endMs === clip.startMs && to.startMs !== clip.startMs)
          set(c, { startMs: c.startMs, endMs: to.startMs });
        if (c.startMs === clip.endMs && to.endMs !== clip.endMs) set(c, { startMs: to.endMs, endMs: c.endMs });
      }
    }
  }
  set(clip, to);
  next.accents.sort(order);
  next.captions.sort(order);
  return next;
}
export function removeClip(s: EditingStep, id: string): EditingStep {
  return {
    ...s,
    accents: s.accents.filter((a) => a.id !== id),
    captions: s.captions
      .filter((c) => c.id !== id)
      .map((c) => {
        if (c.linkedAccentId !== id) return c;
        const { linkedAccentId: _old, ...caption } = c;
        return caption;
      }),
  };
}
export function splitCaption(step: EditingStep, c: TourCaption, at: number) {
  const { linkedAccentId: _old, ...first } = c;
  const second = { ...first, id: crypto.randomUUID(), startMs: at, text: "" };
  const next = removeClip(step, c.id);
  next.captions.push({ ...first, endMs: at }, second);
  next.captions.sort(order);
  return { next, second };
}
export function rebind(step: EditingStep, c: TourAccent, widgetId: string) {
  const id = crypto.randomUUID();
  return {
    ...step,
    accents: step.accents.map((a) =>
      a.id === c.id ? { ...a, id, anchor: { kind: "widget" as const, widgetId } } : a,
    ),
    captions: step.captions.map((x) => (x.linkedAccentId === c.id ? { ...x, linkedAccentId: id } : x)),
  };
}
export interface Repair {
  tour: Tour;
  affected: number[];
  missing: number;
}
export function repair(
  tour: Tour,
  index: number,
  widgets: Widget[],
  replacement: string,
  cue?: TourAccent,
  all = false,
): Repair {
  const affected: number[] = [];
  let missing = 0;
  const oldId = cue?.anchor?.kind === "widget" ? cue.anchor.widgetId : null;
  let next = tour;
  for (const [i, key] of tour.order.entries()) {
    const original = tracks(tour.byId[key]!);
    if (!cue && index !== i) continue;
    const hits = original.accents.filter(
      (a) => a.id === cue?.id || (all && oldId && a.anchor?.kind === "widget" && a.anchor.widgetId === oldId),
    );
    if (cue && !hits.length) continue;
    if (!cue) next = replaceStep(next, key, { kind: "widget", widgetId: replacement });
    let s = tracks(next.byId[next.order[i]!]!);
    const targets = takeTargets(widgets, tourFrame(widgets, s.target)?.box);
    for (const hit of hits) s = rebind(s, hit, replacement);
    const changedIds = new Set(
      s.accents.filter((a) => !original.accents.some((prev) => prev.id === a.id)).map((a) => a.id),
    );
    s.accents = s.accents.map((a) => {
      if (cue && !changedIds.has(a.id)) return a;
      const anchor = a.anchor;
      if (!anchor || (anchor.kind === "widget" && !targets.allowed(anchor.widgetId))) {
        missing++;
        return { ...a, anchor: null };
      }
      return a;
    });
    affected.push(i + 1);
    next = changeStep(next, s);
  }
  return { tour: next, affected, missing };
}

export interface Cut {
  tour: Tour;
  id: string;
  at: number;
}
export interface History {
  past: Cut[];
  current: Cut;
  future: Cut[];
}
export function remember(h: History, next: Cut, merge = false): History {
  return { past: merge ? h.past : [...h.past.slice(-59), h.current], current: next, future: [] };
}
export function travel(h: History, redo: boolean): History {
  const { past, current, future } = h;
  if (redo) return future.length ? { past: [...past, current], current: future[0]!, future: future.slice(1) } : h;
  return past.length ? { past: past.slice(0, -1), current: past.at(-1)!, future: [current, ...future] } : h;
}
