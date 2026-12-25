import { useSyncExternalStore } from "react";
import type { Vec2 } from "@remo/model";

/**
 * Where the comment pins stand, in world units.
 *
 * The comments own the threads; another layer over the same objects — the vote counter —
 * has to keep clear of a pin, and must not load or anchor the threads a second time.
 */
const NONE: readonly Vec2[] = [];
let pins = NONE;
const listeners = new Set<() => void>();

export function publishPins(next: readonly Vec2[]): void {
  if (next.length === pins.length && next.every((pin, at) => pin.x === pins[at]!.x && pin.y === pins[at]!.y)) return;
  pins = next;
  for (const listener of listeners) listener();
}

export function useCommentPins(): readonly Vec2[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pins,
    () => NONE,
  );
}
