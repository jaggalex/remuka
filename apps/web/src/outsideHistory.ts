import type { BoardDocument } from "@remo/doc";

/**
 * Steps of ⌘Z that live beside the document (ADR-285, ADR-361, ADR-381).
 *
 * The Yjs stack knows only this person's document edits. A comment pin moves in SQL, a
 * comment is written, resolved or deleted there, and a picture on its way is not in the room yet.
 * Without an entry for them ⌘Z would silently take back the canvas edit made before.
 * An entry is current while the Yjs step it was made after is still the latest one, so
 * the two histories keep the order in which the person worked.
 */
interface Step {
  checkpoint: unknown;
  /** Goes back and forth: a pin move. */
  replay?: (reverse: boolean) => Promise<void>;
  /** Answers one ⌘Z and is gone: there is nothing to redo. */
  once?: () => void;
  /** A word about a comment: several in a row are answered by one ⌘Z (ADR-381). */
  comment?: boolean;
}
interface History { past: Step[]; future: Step[]; busy: boolean; version: number; listeners: Set<() => void> }
const boards = new WeakMap<BoardDocument, History>();
function history(board: BoardDocument) {
  let state = boards.get(board);
  if (!state) {
    state = { past: [], future: [], busy: false, version: 0, listeners: new Set() };
    boards.set(board, state);
  }
  return state;
}
function changed(state: History) {
  state.version++;
  for (const handler of state.listeners) handler();
}
export function subscribeOutsideHistory(board: BoardDocument, handler: () => void) {
  const listeners = history(board).listeners;
  listeners.add(handler);
  return () => { listeners.delete(handler); };
}
export const outsideHistoryVersion = (board: BoardDocument) => history(board).version;

/** Pin edits live in SQL and have no Yjs undo entry. The current local CRDT step keeps the two histories in order. */
export function recordPinMove(board: BoardDocument, replay: NonNullable<Step["replay"]>) {
  const state = history(board);
  board.undo.stopCapturing();
  state.past.push({ checkpoint: board.undo.undoStack.at(-1), replay });
  state.future.length = 0;
  changed(state);
}

export interface OnceStep {
  /** The document step that now belongs to this one is on top: stay the latest. */
  advance(): void;
  /** Nothing to answer for any more: it failed, or it became a document step. */
  drop(): void;
}

/** Take the next ⌘Z for something the document's history cannot take back. */
export function recordOnce(board: BoardDocument, once: () => void, comment = false): OnceStep {
  const state = history(board);
  board.undo.stopCapturing();
  const step: Step = { checkpoint: board.undo.undoStack.at(-1), once, comment };
  const remove = () => {
    const at = state.past.indexOf(step);
    if (at >= 0) state.past.splice(at, 1);
    return at >= 0;
  };
  state.past.push(step);
  changed(state);
  return {
    advance() {
      if (!remove()) return;
      step.checkpoint = board.undo.undoStack.at(-1);
      state.past.push(step);
      changed(state);
    },
    drop() { if (remove()) changed(state); },
  };
}

export function hasOutsideStep(board: BoardDocument, redo: boolean) {
  const state = history(board);
  const entry = (redo ? state.future : state.past).at(-1);
  return !!entry && entry.checkpoint === board.undo.undoStack.at(-1);
}
export function replayOutside(board: BoardDocument, redo: boolean) {
  const state = history(board);
  if (state.busy) return true;
  if (!hasOutsideStep(board, redo)) return false;
  const stack = redo ? state.future : state.past;
  const entry = stack.pop()!;
  const replay = entry.replay;
  if (!replay) {
    // The word promises that the next press is the canvas again, so the comments written
    // right before this one do not ask for a press each.
    if (entry.comment) while (stack.at(-1)?.comment && hasOutsideStep(board, redo)) stack.pop();
    entry.once?.();
    changed(state);
    return true;
  }
  state.busy = true;
  void replay(!redo).then(() => {
    (redo ? state.past : state.future).push(entry);
  }).catch(failure => {
    // A peer may already have moved the same pin. Retrying must not overwrite their move.
    if (![403, 404, 409].includes(failure?.status)) stack.push(entry);
  }).finally(() => { state.busy = false; changed(state); });
  changed(state);
  return true;
}
