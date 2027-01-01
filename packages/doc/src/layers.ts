import type { BoardDocument } from "./board";
export * from "./layerOrder";
export { topZ } from "@remo/model/stacking";

/**
 * Lock and stacking order.
 *
 * Both are decisions about the whole board rather than about one object, and both were
 * the source of subtle bugs when they lived next to the commands that happened to use
 * them: a locked object that could still be restyled, a connector whose layer nobody
 * could change (ADR-039, ADR-040). The order itself is in `layerOrder.ts`.
 */

/* ---------------------------------------------------------------- locking --- */

/** Who is taking or releasing the lock; absent keeps a legacy, authorless lock. */
export interface LockActor {
  id: string;
  name: string;
}

/**
 * Lock or unlock the selection.
 *
 * A locked object cannot be moved, resized, edited or deleted, but it can still be
 * selected and unlocked. The lock records its author (ADR-107); releasing it clears the
 * author too, so the next lock belongs to whoever takes it. One transaction, one undo
 * step (ADR-040).
 *
 * The permission check lives in the caller (`canUnlock`): this function is the document
 * write, and a raw document client can still bypass it.
 */
export function setLocked(
  board: BoardDocument,
  ids: readonly string[],
  locked: boolean,
  actor?: LockActor | null,
): void {
  board.transact(() => {
    for (const id of ids) {
      const widget = board.readWidget(id);
      if (!widget) continue;
      // Locking an already locked object must not take authorship from its author.
      if (locked && widget.locked) continue;
      const next = { ...widget };
      if (locked) {
        next.locked = true;
        if (actor) {
          next.lockedBy = actor.id;
          next.lockedByName = actor.name;
        }
        next.lockedAt = Date.now();
      } else {
        delete next.locked;
        delete next.lockedBy;
        delete next.lockedByName;
        delete next.lockedAt;
      }
      board.widgets.set(id, next);
    }
  });
}
