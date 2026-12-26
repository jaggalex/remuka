import { useSelectedCommand } from "./selection-ui/commandExecution";
import { useCallback, useMemo } from "react";
import {
  shapePresetStyle,
  type ShapePreset,
  type StickySize,
  type StickySide,
} from "@remo/model";
import {
  clearTextFormatting,
  setFillColor,
  setNoteFontSize,
  setNoteTextAlign,
  setNoteTextVAlign,
  setShapeKind,
  setShapeStyle,
  setStickerVisual,
  setStickySize,
  setTextColor,
  toggleNoteMark,
  type BoardDocument,
} from "@remo/doc";
import { togglePeek } from "./peekStore";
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
  canConnect,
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
  /** The registry's answer for `connect`: one object starts a line, two are joined. */
  canConnect: boolean;
  openMenu: (anchor: HTMLElement) => void;
  openProperties: () => void;
  applyLineBlock: (block: BarBlock, side?: StickySide) => void;
  applyLineIndent: (direction: 1 | -1, side?: StickySide) => void;
  setEditingId: (id: string | null, side?: StickySide) => void;
}): StickyBarActions {
  const run = useSelectedCommand(board, selectedIds);
  /** The side the selected sticker currently draws; the bar edits that side. */
  const selectedSide = useCallback((): StickySide => {
    const id = selectedIds[0];
    return (id ? board.readWidget(id)?.side : undefined) ?? "front";
  }, [board, selectedIds]);

  return useMemo(
    () => ({
      run,
      setVisual: (value) => run("sticky.visual", () => {
        if (selectedIds.length === 1) setStickerVisual(board, selectedIds[0]!, value);
      }),
      setColor: (name, surface) => run("colour", () => setFillColor(board, selectedIds, name), surface),
      setInk: (color, surface) => run("text.colour", () => setTextColor(board, selectedIds, color), surface),
      setStroke: (color, surface) => run("shape.border", () => setShapeStyle(board, selectedIds, { strokeColor: color }), surface),
      setStrokeWidth: (width, surface) => run("shape.borderWidth", () => setShapeStyle(board, selectedIds, { strokeWidth: width }), surface),
      setStrokeStyle: (strokeStyle, surface) =>
        run("shape.border", () => setShapeStyle(board, selectedIds, { strokeStyle }), surface),
      setShapeKind: (kind, surface) => run("shape.kind", () => setShapeKind(board, selectedIds, kind), surface),
      setSize: (size: StickySize) => setStickySize(board, selectedIds, size),
      setFont: (size, surface) => run("text.size", () => setNoteFontSize(board, selectedIds, size), surface),
      toggleMark: (mark, surface) =>
        run(`text.${mark}`, () => toggleNoteMark(board, selectedIds, mark, selectedSide()), surface),
      setLineBlock: (block) => run(
        block === "check" ? "text.checklist" : block === "bullet" ? "text.bullet" : "text.block",
        () => applyLineBlock(block, selectedSide()),
      ),
      setLineIndent: (direction) => applyLineIndent(direction, selectedSide()),
      clearFormatting: () => clearTextFormatting(board, selectedIds, selectedSide()),
      setAlign: (align, surface) =>
        run("text.align", () => setNoteTextAlign(board, selectedIds, align), surface),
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
      edit: (surface) => run("editText", () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, selectedSide());
      }, surface),
      addBack: () => run("sticky.back", () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "back");
      }),
      editBack: () => run("sticky.back", () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "back");
      }),
      editFront: () => run("sticky.front", () => {
        const id = selectedIds[0];
        if (id) setEditingId(id, "front");
      }),
      connect: () => run("connect", connectSelection),
      peek: () => void togglePeek(board.snapshot().widgets, selectedIds),
      canConnect,
      openMenu,
      openProperties: () => run("properties", openProperties),
    }),
    [
      applyLineBlock,
      applyLineIndent,
      board,
      canConnect,
      connectSelection,
      openMenu,
      openProperties,
      requestDelete,
      run,
      selectedIds,
      selectedSide,
      setEditingId,
    ],
  );
}
