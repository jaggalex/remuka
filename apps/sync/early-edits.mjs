/**
 * Edits that reach a document before its stored state does (ADR-369).
 *
 * A socket's document takes edits while the room is still being read, and nothing listens to
 * it yet. The store asks for them once, in the same turn in which it applies the stored state,
 * so an edit is either here or seen by the listener attached right after.
 */
import { Y } from "./y.mjs";

/** An update with no structs and no deletions. */
const EMPTY_BYTES = 2;

/**
 * Fill a loading document with its stored updates. Returns the update the store does not have
 * yet, or null. An edit of an object that was still missing is included: Yjs holds it aside
 * without an event, and `encodeStateAsUpdate` carries what is held.
 */
export function applyStored(ydoc, updates) {
  const early = Y.encodeStateAsUpdate(ydoc);
  for (const update of updates) Y.applyUpdate(ydoc, update);
  if (early.length <= EMPTY_BYTES) return null;
  if (!updates.length) return early;

  // A client that comes back sends its whole document; only the news is worth a log row.
  const stored = Y.mergeUpdates(updates);
  const known = Y.encodeStateVectorFromUpdate(stored);
  const snapshot = Y.createSnapshot(Y.decodeUpdate(stored).ds, Y.decodeStateVector(known));
  return Y.snapshotContainsUpdate(snapshot, early) ? null : Y.diffUpdate(early, known);
}
