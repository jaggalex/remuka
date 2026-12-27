import { useEffect, useState, useSyncExternalStore } from "react";
import type { PlacedChip } from "./chipPlacement";

/**
 * How a vote is given at this zoom (ADR-366 §5): by a "+", by the number itself, or not
 * before the board comes closer. The voting line and the panel say it in words.
 */
export type VoteReach = "plus" | "number" | "far";

/** `seen` — whether an object of the session is on the canvas at all. */
export function reachOf(places: Iterable<PlacedChip>, seen: boolean): VoteReach {
  let number = false;
  for (const { form } of places) {
    if (form === "count") number = true;
    else if (form !== "bare") return "plus";
  }
  return number ? "number" : seen ? "far" : "plus";
}

/** A pinch passes several answers in a second; the words change when it has stopped. */
const SETTLE_MS = 300;

let current: VoteReach = "plus";
const listeners = new Set<() => void>();
const publish = (reach: VoteReach) => {
  if (reach === current) return;
  current = reach;
  for (const listener of listeners) listener();
};

/** The answer once the camera rests, told to the panel as well while the line is there. */
export function useSettledReach(reach: VoteReach): VoteReach {
  const [settled, settle] = useState(reach);
  useEffect(() => {
    if (reach === settled) return;
    const timer = window.setTimeout(() => settle(reach), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [reach, settled]);
  useEffect(() => publish(settled), [settled]);
  useEffect(() => () => publish("plus"), []);
  return settled;
}

export const useVoteReach = (): VoteReach => useSyncExternalStore(
  (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  () => current,
  () => current,
);
