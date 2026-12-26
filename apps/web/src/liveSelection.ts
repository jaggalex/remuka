import { useRef } from "react";

/** The ids whose objects are still in the room; the same array when none is gone. */
export function liveIds<T extends readonly string[]>(ids: T, widgets: readonly { id: string }[]): T | string[] {
  if (!ids.length) return ids;
  const present = new Set(widgets.map((widget) => widget.id));
  return ids.every((id) => present.has(id)) ? ids : ids.filter((id) => present.has(id));
}

/**
 * The selection everything reads (ADR-364 §4, §6).
 *
 * Another person may delete a chosen object. The id stays in the state, so undoing the
 * deletion chooses the object again, but no bar, counter, menu or command ever sees it. The
 * array changes only when its ids do.
 */
export function useLiveSelection(chosen: string[], widgets: readonly { id: string }[]): string[] {
  const last = useRef(chosen);
  const live = liveIds(chosen, widgets);
  const same = live.length === last.current.length && live.every((id, index) => id === last.current[index]);
  if (!same) last.current = live;
  return last.current;
}
