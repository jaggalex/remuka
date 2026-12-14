import type { Tour, TourStep } from "../tourTypes";

function intervals(step: TourStep) {
  const accents = step.accents ?? [];
  const captions = step.captions ?? [];
  const edges = new Set([0]);
  for (const cue of [...accents, ...captions]) {
    edges.add(cue.startMs);
    edges.add(cue.endMs);
  }
  const reveals = new Map<string, number>();
  for (const { anchor, effect, startMs } of accents) {
    if (effect === "reveal" && anchor?.kind === "widget" && !reveals.has(anchor.widgetId)) {
      reveals.set(anchor.widgetId, startMs);
    }
  }
  // Reuse identical visibility sets: a caption boundary must not invalidate the board raster.
  let hidden = new Set(reveals.keys());
  return [...edges].sort((a, b) => a - b).map(at => {
    const includes = (cue: { startMs: number; endMs: number }) => at >= cue.startMs && at < cue.endMs;
    for (const [key, start] of reveals) {
      if (at === start) {
        hidden = new Set(hidden);
        hidden.delete(key);
      }
    }
    return { at, accent: accents.find(includes), caption: captions.find(includes), hidden };
  }).reverse();
}

export function timeline(tour: Tour) {
  let total = 0;
  const steps = tour.order.map(id => {
    const step = tour.byId[id]!;
    const start = total;
    total += step.durationMs ?? step.seconds * 1000;
    return { step, start, end: total, intervals: intervals(step) };
  });
  return { steps, total };
}

/** Sample absolute active time. Dropped frames must not extend the remaining steps. */
export function sample(line: ReturnType<typeof timeline>, elapsed: number) {
  const time = Math.max(0, Math.min(line.total, elapsed));
  const found = line.steps.findIndex(entry => time < entry.end);
  const index = found === -1 ? line.steps.length - 1 : found;
  const entry = line.steps[index];
  const offsetMs = entry ? Math.min(Math.floor(time), entry.end - 1) - entry.start : 0;
  return {
    index,
    offsetMs,
    cues: entry?.intervals.find(item => item.at <= offsetMs),
    fraction: line.total ? time / line.total : 0,
    done: time === line.total,
  };
}
