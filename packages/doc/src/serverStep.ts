import type { Widget } from "@remo/model";
import type { BoardDocument } from "./board";
import { LOCAL_ORIGIN, SERVER_STEP_ORIGIN } from "./origins";

type UndoStep = BoardDocument["undo"]["undoStack"][number];

/**
 * A write the server made for this person, turned into their own undo step (ADR-361).
 *
 * A picture is created and replaced by a server command (ADR-249), so its change arrives
 * like a peer's and the undo stack does not see it. The object is put back to what it was
 * (`before`, or absent) outside the history and set again as a local edit. From then on it
 * is an ordinary step: undo, redo and other people's later edits follow the rules of any
 * other object, and there is no second history to keep in order.
 *
 * Both writes happen in one task, so no frame is painted between them here. `join` names
 * the step this write continues — the earlier pictures of one drop — and is used only while
 * that step is still the latest. Returns the step, or undefined when the object is gone.
 */
export function adoptServerWrite(
  board: BoardDocument,
  id: string,
  before: Widget | null,
  join?: UndoStep,
): UndoStep | undefined {
  const written = board.widgets.get(id);
  if (!written) return undefined;
  dropServerWrite(board, id, before);
  board.transact(() => board.widgets.set(id, written), LOCAL_ORIGIN, { join });
  // Letters typed right after must not become part of the picture's step.
  board.stopCapturing();
  return board.undo.undoStack.at(-1);
}

/** Take the server's write back without a step: the person cancelled before it arrived. */
export function dropServerWrite(board: BoardDocument, id: string, before: Widget | null): void {
  const written = board.widgets._map.get(id);
  if (!written || written.deleted) return;
  const replaced = written.left;
  board.transact(() => {
    if (before) board.widgets.set(id, before);
    else board.widgets.delete(id);
  }, SERVER_STEP_ORIGIN, { merge: true });
  // The restored value stands for the one the server replaced. Yjs keeps that link itself
  // when it redoes an item; without it the person's earlier steps on this object — the
  // upload, a move — would find nothing to undo and fall through to an unrelated one.
  const restored = board.widgets._map.get(id);
  if (before && replaced && restored) replaced.redone = restored.id;
}
