import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { hasOutsideStep, outsideHistoryVersion, replayOutside, subscribeOutsideHistory } from "./outsideHistory";
import type { BoardDocument } from "@remo/doc";

/**
 * Undo and redo for the rail (ADR-119).
 *
 * The document owns the stacks; this hook only makes React repaint, because a rail
 * button is outside the canvas that observes the document.
 */
export function useBoardHistory(board: BoardDocument, notice: (text: null) => void) {
  useSyncExternalStore(useCallback(fn => subscribeOutsideHistory(board, fn), [board]), () => outsideHistoryVersion(board));
  const [, forceRender] = useState(0);
  // A step back or forward makes "1 connector is deleted" untrue (ADR-373), from the rail and the keys.
  useEffect(() => {
    const step = () => notice(null);
    board.undo.on("stack-item-popped", step);
    return () => board.undo.off("stack-item-popped", step);
  }, [board, notice]);
  const undo = useCallback(() => {
    if (!replayOutside(board, false)) board.undoOnce();
    forceRender((n) => n + 1);
  }, [board]);
  const redo = useCallback(() => {
    if (!replayOutside(board, true)) board.redoOnce();
    forceRender((n) => n + 1);
  }, [board]);
  return { undo, redo, forceRender, outsideUndo: hasOutsideStep(board, false), outsideRedo: hasOutsideStep(board, true) };
}
