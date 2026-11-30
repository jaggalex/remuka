import { hasBackSide, type StickySide, type Widget } from "@remo/model";
import { useSyncExternalStore } from "react";

/**
 * One sticker's other side, for one person (ADR-325).
 *
 * A peek is a read: it never touches Yjs, the server command or the room's confirmed
 * `answers:<frameId>` state. Three readers need the same answer — the painter, the
 * selection badge and the development probe — and none of them sits next to the key
 * that toggles it, so the state lives in this small store (the image viewer's pattern).
 */

export interface Peek {
  id: string;
  /** The side this person sees while the peek is on. */
  side: StickySide;
  /** The room's confirmed side when the peek started; a change ends the peek. */
  confirmed: StickySide;
}

let current: Peek | null = null;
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

const sideOf = (widget: Pick<Widget, "side">): StickySide =>
  widget.side === "back" ? "back" : "front";

/**
 * Toggle the peek for the current selection.
 *
 * Returns true when the key was consumed: a peek is open (so Space closes it) or the
 * selection is exactly one two-sided sticker. Any other selection leaves Space alone.
 */
export function togglePeek(widgets: readonly Widget[], selectedIds: readonly string[]): boolean {
  if (current) {
    current = null;
    emit();
    return true;
  }
  if (selectedIds.length !== 1) return false;
  const widget = widgets.find((candidate) => candidate.id === selectedIds[0]);
  if (!widget || widget.type !== "sticky_note" || !hasBackSide(widget)) return false;
  const confirmed = sideOf(widget);
  current = {
    id: widget.id,
    side: confirmed === "back" ? "front" : "back",
    confirmed,
  };
  emit();
  return true;
}

/** Close the peek, if one is open. Safe to call from any reset effect. */
export function clearPeek(): void {
  if (current === null) return;
  current = null;
  emit();
}

/** The local side for this note, or null when it draws the confirmed side. */
export function peekSideOf(id: string): StickySide | null {
  return current?.id === id ? current.side : null;
}

/** The open peek, for the probe and for reset checks. */
export function currentPeek(): Peek | null {
  return current;
}

export function usePeek(): Peek | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
