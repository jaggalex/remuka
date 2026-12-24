import { useSyncExternalStore } from "react";

const query = () => window.matchMedia?.("(pointer: coarse)");

function subscribe(listener: () => void): () => void {
  const media = query();
  media?.addEventListener?.("change", listener);
  return () => media?.removeEventListener?.("change", listener);
}

/** The main pointer is a finger. A tablet may change its mind when a mouse is connected. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false, () => false);
}
