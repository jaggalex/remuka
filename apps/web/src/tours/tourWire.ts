import type { Tour, TourStep } from "../tourTypes";

// seconds is the ordinary editor's display unit. Never persist two clocks.
type TimedStep = Omit<TourStep, "seconds"> & Required<Pick<TourStep, "durationMs" | "accents" | "captions">>;
export type WireTour = (Tour & { schema: 1 }) | (Omit<Tour, "schema" | "byId"> & {
  schema: 2;
  byId: Record<string, TimedStep>;
});

export function readTour(tour: WireTour): Tour {
  if (tour.schema === 1) return tour;
  if (tour.schema !== 2) throw new Error("Unsupported tour version");
  return {
    ...tour,
    byId: Object.fromEntries(tour.order.map(id => {
      const step = tour.byId[id]!;
      return [id, { ...step, seconds: step.durationMs / 1000 }];
    })),
  };
}

export function writeTour(tour: Tour): WireTour {
  if (tour.schema === 1) return { ...tour, schema: 1 };
  // Trying then removing the last highlight must not take guest sharing away.
  // A saved v2 route can never be downgraded by an older editor.
  if (!tour.revision && tour.order.every(id => {
    const step = tour.byId[id]!;
    return !step.accents?.length && !step.captions?.length && Number.isInteger(step.seconds);
  })) {
    return {
      ...tour, schema: 1,
      byId: Object.fromEntries(tour.order.map(id => {
        const { durationMs: _duration, accents: _accents, captions: _captions, ...step } = tour.byId[id]!;
        return [id, step];
      })),
    };
  }
  return {
    ...tour, schema: 2,
    byId: Object.fromEntries(tour.order.map(id => {
      const { seconds, ...step } = tour.byId[id]!;
      return [id, {
        ...step,
        durationMs: step.durationMs ?? Math.round(seconds * 1000),
        accents: step.accents ?? [],
        captions: step.captions ?? [],
      }];
    })),
  };
}

export function cloneStep(source: TourStep, stepId: string): TourStep {
  const step = structuredClone(source);
  step.stepId = stepId;
  const ids = new Map<string, string>();
  for (const accent of step.accents ?? []) {
    const id = crypto.randomUUID();
    ids.set(accent.id, id);
    accent.id = id;
  }
  for (const caption of step.captions ?? []) {
    caption.id = crypto.randomUUID();
    if (caption.linkedAccentId) caption.linkedAccentId = ids.get(caption.linkedAccentId)!;
  }
  return step;
}
