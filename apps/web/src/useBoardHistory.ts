import { useCallback, useState, useSyncExternalStore } from "react";
import { hasOutsideStep, outsideHistoryVersion, replayOutside, subscribeOutsideHistory } from "./outsideHistory";
import type { BoardDocument } from "@remo/doc";

/**
 * Undo and redo for the rail (ADR-119).
 *
 * The document owns the stacks; this hook only makes React repaint, because a rail
 * button is outside the canvas that observes the document.
 */
export function useBoardHistory(board: BoardDocument) {
  useSyncExternalStore(useCallback(fn => subscribeOutsideHistory(board, fn), [board]), () => outsideHistoryVersion(board));
  const [, forceRender] = useState(0);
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
