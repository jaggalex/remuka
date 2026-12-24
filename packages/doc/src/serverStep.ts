import type { Widget } from "@remo/model";
import * as Y from "yjs";
import type { BoardDocument } from "./board";
import { LOCAL_ORIGIN, SERVER_STEP_ORIGIN } from "./origins";

/**
 * A write the server made for this person, as their own undo step (ADR-361).
 *
 * A picture is created and replaced by a server command (ADR-249), so its change arrives
 * like a peer's and Yjs leaves it out of the undo stack. The step is added to the stack
 * by hand: it names the item the server inserted and the item that one took the place of.
 * Nothing is written to the document, so a peer sees one change, and an edit they made
 * meanwhile has nothing to conflict with.
 *
 * This is the only file that knows how Yjs keeps a map entry (`_map`, `left`, `keep`,
 * `redone`) and a stack item. `serverStep.test.ts` names the Yjs version these were read in.
 */
export type UndoStep = BoardDocument["undo"]["undoStack"][number];

/** One write seen on arrival. Undo needs the item, not only its value. */
export interface ServerWrite {
  id: string;
  value: Widget;
  /** What stood under this id before, or null for a new object. */
  before: Widget | null;
  item: Y.Item;
  replaced: Y.Item | null;
}

const itemOf = (board: BoardDocument, id: string) => board.widgets._map.get(id);

function rangeOf(item: Y.Item | null) {
  const range = Y.createDeleteSet();
  if (item) range.clients.set(item.id.client, [{ clock: item.id.clock, len: item.length }]);
  return range;
}

/**
 * Say that `to` stands for `from`, the way Yjs links an item it redoes. The mark is set
 * through the document: Yjs folds neighbouring removed items into one, so the object seen
 * on arrival may no longer be the one that undo reads.
 */
function link(board: BoardDocument, from: Y.Item, to: Y.Item): void {
  board.doc.transact((transaction) => {
    Y.iterateDeletedStructs(transaction, rangeOf(from), (struct) => {
      if (struct instanceof Y.Item) struct.redone = to.id;
    });
  }, SERVER_STEP_ORIGIN);
}

/**
 * Read the write that `event` brought for `id`. Call it from a `widgets` observer: right
 * after the observers Yjs drops the content of the replaced item, and undo would have
 * nothing to bring back, so that item is marked as kept here.
 *
 * Null when the event is this person's own, when nothing new stands there or it is not a
 * picture, and when the write came together with somebody's later change: the object is
 * theirs as well then.
 */
export function readServerWrite(board: BoardDocument, event: Y.YMapEvent<Widget>, id: string): ServerWrite | null {
  const { transaction } = event;
  const item = itemOf(board, id);
  const isNew = (entry: Y.Item) => entry.id.clock >= (transaction.beforeState.get(entry.id.client) ?? 0);
  if (transaction.local || !item || item.deleted || !isNew(item)) return null;
  const left = item.left;
  if (left && isNew(left)) return null;
  const value = board.widgets.get(id)!;
  // A kept item stays in memory, so what peers do to other objects is not marked.
  if (value.type !== "image") return null;
  const change = event.changes.keys.get(id);
  if (change?.action === "add") return { id, value, before: null, item, replaced: null };
  if (change?.action !== "update" || !left) return null;
  left.keep = true;
  return { id, value, before: change.oldValue as Widget, item, replaced: left };
}

/** The object is or was in this room: a key that has been set stays known after a removal. */
export const hasArrived = (board: BoardDocument, id: string) => itemOf(board, id) !== undefined;

/** Nobody has changed the object since the server wrote it. */
export const isUntouched = (board: BoardDocument, write: ServerWrite) =>
  itemOf(board, write.id) === write.item && !write.item.deleted;

/**
 * Make the write this person's latest step, or a part of `join` — the earlier pictures of
 * one drop — while that step is still the latest. Undefined when the object has changed.
 */
export function adoptServerWrite(board: BoardDocument, write: ServerWrite, join?: UndoStep): UndoStep | undefined {
  if (!isUntouched(board, write)) return undefined;
  const { undo } = board;
  // A new step ends what could be redone, as any edit does.
  undo.clear(false, true);
  const insertions = rangeOf(write.item);
  const deletions = rangeOf(write.replaced);
  let step = undo.undoStack.at(-1);
  const joins = Boolean(join) && step === join;
  if (step && joins) {
    step.insertions = Y.mergeDeleteSets([step.insertions, insertions]);
    step.deletions = Y.mergeDeleteSets([step.deletions, deletions]);
  } else {
    step = { insertions, deletions, meta: new Map() };
    undo.undoStack.push(step);
  }
  // Letters typed right after must not become part of the picture's step.
  board.stopCapturing();
  undo.emit(joins ? "stack-item-updated" : "stack-item-added", [
    { stackItem: step, type: "undo", origin: LOCAL_ORIGIN, changedParentTypes: new Map() }, undo,
  ]);
  return step;
}

/** The server wrote the same record again: a picture replaced with the file it already had. */
export const changesNothing = ({ value, before }: ServerWrite) => before !== null
  && [...new Set([...Object.keys(value), ...Object.keys(before)])].every((key) =>
    JSON.stringify(value[key as keyof Widget]) === JSON.stringify(before[key as keyof Widget]));

/**
 * Let the write stand for the item it replaced, the way Yjs links an item it redoes.
 * Without the link the person's earlier steps on the object would find nothing to undo.
 */
export function passServerWrite(board: BoardDocument, write: ServerWrite): void {
  if (write.replaced && isUntouched(board, write)) link(board, write.replaced, write.item);
}

/** Undoing this step would change something: at least one of its objects is as it left them. */
export function hasEffect(board: BoardDocument, step: UndoStep): boolean {
  for (const item of board.widgets._map.values()) {
    if (!item.deleted && Y.isDeleted(step.insertions, item.id)) return true;
  }
  return false;
}

/**
 * Take the write back without a step: the person cancelled before it arrived.
 *
 * A new object is removed by deleting the server's own item, so an edit a peer makes at
 * the same moment outlives the removal. A changed object is left alone.
 */
export function dropServerWrite(board: BoardDocument, write: ServerWrite): void {
  if (!isUntouched(board, write)) return;
  const { id, before, replaced } = write;
  board.transact(() => {
    if (before) board.widgets.set(id, before);
    else board.widgets.delete(id);
  }, SERVER_STEP_ORIGIN, { merge: true });
  // The restored value stands for the one the server replaced, as in `passServerWrite`.
  const restored = itemOf(board, id);
  if (replaced && restored) link(board, replaced, restored);
}
