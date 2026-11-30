import type { StickySide } from "@remo/model";
import { useSyncExternalStore } from "react";

/**
 * The card a quiz shows, as a view override (ADR-326).
 *
 * A quiz is room state in awareness, but the painter and the development probe sit far
 * from the presenter hook. This small store carries the one thing they need — the active
 * card and the side the room is looking at — the same way `peekStore` carries a personal
 * peek (ADR-325). It never writes to Yjs and never survives the quiz.
 */

export interface QuizCard {
  cardId: string;
  /** The side the room is looking at: always the front until the answer is revealed. */
  side: StickySide;
}

let current: QuizCard | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Set or clear the shown card; a same-value write does not repaint. */
export function setQuizCard(next: QuizCard | null): void {
  if (current?.cardId === next?.cardId && current?.side === next?.side) return;
  current = next;
  emit();
}

export function currentQuizCard(): QuizCard | null {
  return current;
}

export function useQuizCard(): QuizCard | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
