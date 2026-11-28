import { useCallback, useMemo } from "react";
import {
  shapePresetStyle,
  type Elevation,
  type ShapeKind,
  type ShapePreset,
  type StickySize,
  type StickySide,
  type TextMarks,
} from "@remo/model";
import {
  clearTextFormatting,
  setElevation,
  setFillColor,
  setNoteFontSize,
  setNoteTextAlign,
  setNoteTextVAlign,
  setShapeKind,
  setShapeStyle,
  setStickySize,
  setTextColor,
  toggleNoteMark,
  type BoardDocument,
} from "@remo/doc";
import type { BarBlock } from "./textFormatBar";
import type { StickyBarActions } from "./object-panel/stickyTypes";

/**
 * Everything the floating note bar can do, bound to the current selection (ADR-120).
 *
 * Kept out of `useBoardCommands` because that file is on the architecture ratchet and
 * because the side rule is one feature: the bar formats and edits the side the sticker
 * currently draws (ADR-320), never the hidden one.
 */
export function useStickyActions({
  board,
  selectedIds,
  requestDelete,
  connectSelection,
  canJoinSelection,
  openMenu,
  openProperties,
  applyLineBlock,
  applyLineIndent,
  setEditingId,
}: {
  board: BoardDocument;
  selectedIds: string[];
  requestDelete: (ids: readonly string[]) => void;
  connectSelection: () => void;
  canJoinSelection: boolean;
  openMenu: (anchor: HTMLElement) => void;
  openProperties: () => void;
  applyLineBlock: (block: BarBlock, side?: StickySide) => void;
  applyLineIndent: (direction: 1 | -1, side?: StickySide) => void;
  setEditingId: (id: string | null, side?: StickySide) => void;
}): StickyBarActions {
  /** The side the selected sticker currently draws; the bar edits that side. */
  const selectedSide = useCallback((): StickySide => {
    const id = selectedIds[0];
    return (id ? board.readWidget(id)?.side : undefined) ?? "front";
  }, [board, selectedIds]);

  return useMemo(
    () => ({
      setColor: (name: string) => setFillColor(board, selectedIds, name),
      setInk: (color: string | null) => setTextColor(board, selectedIds, color),
      setStroke: (color: string | null) => setShapeStyle(board, selectedIds, { strokeColor: color }),
      setStrokeWidth: (width: number) => setShapeStyle(board, selectedIds, { strokeWidth: width }),
      setStrokeStyle: (strokeStyle: "normal" | "dashed") =>
        setShapeStyle(board, selectedIds, { strokeStyle }),
      setShapeKind: (kind: ShapeKind) => setShapeKind(board, selectedIds, kind),
      setElevation: (level: Elevation | null) => setElevation(board, selectedIds, level),
      setSize: (size: StickySize) => setStickySize(board, selectedIds, size),
      setFont: (size: number | null) => setNoteFontSize(board, selectedIds, size),
      toggleMark: (mark: keyof TextMarks) =>
        toggleNoteMark(board, selectedIds, mark, selectedSide()),
      setLineBlock: (block) => applyLineBlock(block, selectedSide()),
      setLineIndent: (direction) => applyLineIndent(direction, selectedSide()),
      clearFormatting: () => clearTextFormatting(board, selectedIds, selectedSide()),
      setAlign: (align: "left" | "center" | "right") =>
        setNoteTextAlign(board, selectedIds, align),
      setVAlign: (vAlign: "top" | "middle" | "bottom") =>
        setNoteTextVAlign(board, selectedIds, vAlign),
      applyShapePreset: (preset: ShapePreset) =>
        // One `transact` for fill, outline and width: one chip, one undo step. A preset
        // is a complete look, so it also makes the border solid again (ADR-120).
        setShapeStyle(board, selectedIds, {
          ...shapePresetStyle(preset),
          strokeStyle: "normal",
        }),
      remove: () => requestDelete(selectedIds),
      edit: () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, selectedSide());
      },
      addBack: () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "back");
      },
      editBack: () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "back");
      },
      editFront: () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "front");
      },
      connect: connectSelection,
      canConnect: canJoinSelection,
      openMenu,
      openProperties,
    }),
    [
      applyLineBlock,
      applyLineIndent,
      board,
      canJoinSelection,
      connectSelection,
      openMenu,
      openProperties,
      requestDelete,
      selectedIds,
      selectedSide,
      setEditingId,
    ],
  );
}
