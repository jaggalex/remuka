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
  next.title = title;
  next.goal = tour.goal;
  for (const id of tour.order) {
    const stepId = crypto.randomUUID();
    next.order.push(stepId);
    next.byId[stepId] = { ...tour.byId[id]!, stepId };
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
  const step = { ...newStep(target), caption: old.caption, title: old.title, seconds: old.seconds };
  const byId = { ...tour.byId, [step.stepId]: step };
  delete byId[id];
  return { ...tour, byId, order: tour.order.map(key => key === id ? step.stepId : key) };
}

export function duplicateStep(tour: Tour, id: string): Tour {
  const order = [...tour.order];
  const stepId = crypto.randomUUID();
  order.splice(order.indexOf(id) + 1, 0, stepId);
  return { ...tour, order, byId: { ...tour.byId, [stepId]: { ...tour.byId[id]!, stepId } } };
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
  const seconds = tour.order.reduce((total, key) => total + tour.byId[key]!.seconds, 0);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
