import { useSyncExternalStore } from "react";

/**
 * The tour that plays in the room right now (ADR-380).
 *
 * The player is a modal dialog: the browser draws it above every layer and makes the rest of
 * the page inert. What a person must still be able to answer, an invitation to follow, is
 * therefore drawn inside the dialog, and following ends the tour first, because a tour holds
 * the camera.
 */
export interface OpenTour {
  dialog: HTMLElement;
  close: () => void;
}

let current: OpenTour | null = null;
const listeners = new Set<() => void>();

function set(next: OpenTour | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/** Announce a tour; the returned function takes it back. */
export function openTour(tour: OpenTour): () => void {
  set(tour);
  return () => {
    if (current === tour) set(null);
  };
}

export function useOpenTour(): OpenTour | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}
