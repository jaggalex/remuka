import type { Tour } from "../tourTypes";

export function timeline(tour: Tour) {
  let total = 0;
  const steps = tour.order.map(id => {
    const step = tour.byId[id]!;
    const start = total;
    total += step.seconds * 1000;
    return { step, start, end: total };
  });
  return { steps, total };
}

/** Sample absolute active time. Dropped frames must not extend the remaining steps. */
export function sample(line: ReturnType<typeof timeline>, elapsed: number) {
  const time = Math.max(0, Math.min(line.total, elapsed));
  const index = line.steps.findIndex(entry => time < entry.end);
  return {
    index: index === -1 ? line.steps.length - 1 : index,
    fraction: line.total ? time / line.total : 0,
    done: time === line.total,
  };
}
