import * as Y from "yjs";
import { BoardDocument } from "./board";

/**
 * A detached board from a saved room snapshot (ADR-333).
 *
 * The viewer never joins the live room: it decodes one state update into its own
 * `Y.Doc`, so a write into the live document is impossible by construction rather than
 * by a permission check. Copying out of it still works — the fragment clipboard reads
 * ordinary widgets.
 */
export function boardFromSnapshot(bytes: Uint8Array): BoardDocument {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  return new BoardDocument(doc);
}
