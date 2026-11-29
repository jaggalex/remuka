import { useCallback, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import type { StickySide } from "@remo/model";

export function useBoardEditing(board: BoardDocument) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingSide, setEditingSide] = useState<StickySide>("front");

  /** Open the editor on a chosen side; the visible side is the default. */
  const editWithSide = useCallback(
    (id: string | null, side?: StickySide) => {
      if (id) setEditingSide(side ?? board.readWidget(id)?.side ?? "front");
      setEditingId(id);
    },
    [board],
  );

  return { editingId, editingSide, setEditingId, setEditingSide, editWithSide };
}
