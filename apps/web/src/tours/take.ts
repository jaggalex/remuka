import type { TourAccent, TourStep } from "../tourTypes";

export const maxTime = 120000;
export const maxMarks = 40;
type Mark = Omit<TourAccent, "endMs">;
export interface Take {
  marks: Mark[];
  since: number | null;
  elapsed: number;
  lastPickMs?: number;
  phase: "ready" | "active" | "paused" | "review";
  notice?: "rapid" | "limit";
}
export function emptyTake(): Take {
  return { marks: [], since: null, elapsed: 0, phase: "ready" };
}

export function elapsed(take: Take, now: number) {
  return Math.min(maxTime, take.elapsed + (take.since === null ? 0 : Math.max(0, now - take.since)));
}
export function pause(take: Take, now: number): Take {
  if (take.phase !== "active") return take;
  return { ...take, phase: "paused", elapsed: elapsed(take, now), since: null };
}
export function resume(take: Take, now: number): Take {
  return take.phase === "paused" ? { ...take, phase: "active", since: now } : take;
}
const grid = (time: number) => Math.round(time / 100) * 100;

export function finish(take: Take, now: number): Take {
  const last = take.marks.at(-1);
  if (!last) return take;
  const time = Math.max(1000, last.startMs + 300, grid(elapsed(take, now)));
  return {
    ...take,
    phase: "review",
    since: null,
    elapsed: time,
    notice: time === maxTime || take.marks.length === maxMarks ? "limit" : undefined,
  };
}

export function mark(take: Take, now: number, anchor: NonNullable<Mark["anchor"]>, effect: Mark["effect"]): Take {
  if (take.phase !== "ready" && take.phase !== "active") return take;
  const time = elapsed(take, now);
  const last = take.marks.at(-1);
  const rapid = last && time - (take.lastPickMs ?? last.startMs) < 300;
  if (time >= maxTime || (!rapid && grid(time) > maxTime - 300)) return finish(take, now);
  if (rapid && JSON.stringify(anchor) === JSON.stringify(last.anchor)) return { ...take, notice: "rapid" };
  const marks = rapid ? take.marks.slice(0, -1) : take.marks.slice();
  marks.push({ id: crypto.randomUUID(), startMs: rapid ? last.startMs : grid(time), anchor, effect });
  const next: Take = {
    ...take,
    marks,
    lastPickMs: rapid ? take.lastPickMs : time,
    phase: "active",
    since: take.since ?? now,
    notice: rapid ? "rapid" : undefined,
  };
  return marks.length >= maxMarks ? finish(next, now) : next;
}

// An accepted take is one replacement. Old links refer to a different performance.
export function recordedStep(
  step: TourStep,
  take: Take,
  clear: boolean,
  available: (cue: Mark) => boolean,
): TourStep {
  const captions = clear ? [] : (step.captions ?? []).map(({ linkedAccentId: _link, ...text }) => text);
  const durationMs = Math.max(take.elapsed, captions.at(-1)?.endMs ?? 0);
  const accents = take.marks.map((cue, i) => ({
    ...cue,
    anchor: available(cue) ? cue.anchor : null,
    endMs: take.marks[i + 1]?.startMs ?? take.elapsed,
  }));
  return { ...step, seconds: durationMs / 1000, durationMs, accents, captions };
}
