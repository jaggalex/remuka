import { useEffect } from "react";
import { hasBackSide, type Widget } from "@remo/model";
import type { BoardDocument } from "@remo/doc";
import { clearPeek, usePeek } from "./peekStore";

/**
 * Close the personal peek when the state it described changes (ADR-325).
 *
 * Kept beside the store rather than in `useBoardAppState` for the same reason the state
 * itself is a store: the reset is about one small view, and the app hook is at the file
 * size limit. A selection change, an editor, another room and the room's own confirmed
 * side all end the peek; Space itself toggles it in `useBoardKeyboard`.
 */
export function usePeekReset(
  board: BoardDocument,
  widgets: readonly Widget[],
  selectedIds: readonly string[],
  editingId: string | null,
): void {
  const peek = usePeek();
  useEffect(() => {
    clearPeek();
  }, [board, selectedIds]);
  useEffect(() => {
    if (editingId) clearPeek();
  }, [editingId]);
  useEffect(() => {
    if (!peek) return;
    const widget = widgets.find((candidate) => candidate.id === peek.id);
    const confirmed = widget?.side === "back" ? "back" : "front";
    if (
      !widget ||
      widget.type !== "sticky_note" ||
      !hasBackSide(widget) ||
      confirmed !== peek.confirmed
    ) {
      clearPeek();
    }
  }, [widgets, peek]);
}
