import { cloneStep } from "./tourWire";
import type { Tour, TourStep, TourTarget } from "../tourTypes";

export function freshTour(locale: Tour["locale"], targets: TourTarget[] = []): Tour {
  const steps = targets.map(newStep);
  return {
    schema: 1,
    locale,
    tourId: crypto.randomUUID(),
    revision: null,
    title: "",
    goal: "",
    order: steps.map(step => step.stepId),
    byId: Object.fromEntries(steps.map(step => [step.stepId, step])),
  };
}

export function copyTour(tour: Tour, title: string): Tour {
  const next = freshTour(tour.locale);
  next.schema = tour.schema;
  next.title = title;
  next.goal = tour.goal;
  for (const id of tour.order) {
    const stepId = crypto.randomUUID();
    next.order.push(stepId);
    next.byId[stepId] = cloneStep(tour.byId[id]!, stepId);
  }
  return next;
}

export function newStep(target: TourTarget): TourStep {
  return { stepId: crypto.randomUUID(), seconds: 15, target, title: "", caption: "" };
}

// Replacing a target gives the step a new identity. Old links must not silently
// send someone to an unrelated object. A caption or order change keeps the ID.
export function replaceStep(tour: Tour, id: string, target: TourTarget): Tour {
  const old = tour.byId[id]!;
  const step = cloneStep(old, crypto.randomUUID());
  step.target = target;
  delete step.point;
  for (const cue of step.accents ?? []) {
    // A region is local to the old frame. Keep its timing for explicit repair.
    if (cue.anchor?.kind === "region" || target.kind === "cell") cue.anchor = null;
  }
  const byId = { ...tour.byId, [step.stepId]: step };
  delete byId[id];
  return { ...tour, byId, order: tour.order.map(key => key === id ? step.stepId : key) };
}

export function duplicateStep(tour: Tour, id: string): Tour {
  const order = [...tour.order];
  const stepId = crypto.randomUUID();
  order.splice(order.indexOf(id) + 1, 0, stepId);
  return { ...tour, order, byId: { ...tour.byId, [stepId]: cloneStep(tour.byId[id]!, stepId) } };
}

export function dropStep(tour: Tour, id: string): Tour {
  const byId = { ...tour.byId };
  delete byId[id];
  return { ...tour, order: tour.order.filter(key => key !== id), byId };
}

export function moveStep(tour: Tour, id: string, offset: -1 | 1): Tour {
  const order = [...tour.order];
  const index = order.indexOf(id);
  if (index < 0 || !order[index + offset]) return tour;
  order.splice(index, 1);
  order.splice(index + offset, 0, id);
  return { ...tour, order };
}

export function tourDuration(tour: Tour): string {
  const seconds = Math.ceil(tour.order.reduce((total, key) => total + Math.round(tour.byId[key]!.seconds * 1000), 0) / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// Keep a whole-step highlight and its paired text in sync with the simple
// seconds control. Independently timed clips must never be trimmed implicitly.
export function changeDuration(step: TourStep, seconds: number): TourStep {
  // An empty or partially typed field must not detach a whole-step accent.
  if (!Number.isInteger(seconds * 10) || seconds < 1 || seconds > 120) return { ...step, seconds };
  const durationMs = Math.round(seconds * 1000);
  const accent = step.accents?.length === 1 ? step.accents[0] : undefined;
  if (!accent || accent.startMs || accent.endMs !== step.durationMs) {
    return { ...step, durationMs, seconds };
  }
  return {
    ...step, durationMs, seconds,
    accents: [{ ...accent, endMs: durationMs }],
    captions: step.captions?.map(cue => cue.linkedAccentId === accent.id ? { ...cue, endMs: durationMs } : cue),
  };
}
