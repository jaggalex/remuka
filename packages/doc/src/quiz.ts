import { backTextKey, type Widget } from "@remo/model";
import type { BoardDocument } from "./board";

/**
 * Quiz order (ADR-326).
 *
 * A quiz walks the direct two-sided stickers of one frame, one card at a time. The
 * order is derived from geometry on every client — never stored — so a new card lands
 * where a person sees it without a second list to keep in sync (the table axis rule,
 * ADR-200). Only `sticky_note` with a non-empty back participates: a one-sided note
 * has no answer to reveal.
 */
export interface QuizStep {
  /** The card id; unique within a quiz because it is the widget id. */
  id: string;
  /** The frame whose section is being quizzed. */
  frameId: string;
  /** The sticker this step shows. */
  cardId: string;
}

/** The vertical centre of a card, the row band's sorting key. */
function centreY(widget: Widget): number {
  return widget.y + widget.height / 2;
}

/**
 * The quiz steps of a frame in reading order: rows top to bottom, cards left to right.
 *
 * A row is a group of cards whose vertical centres differ by less than half the
 * smallest card height. Hand-placed notes are never pixel-aligned, so an exact `y`
 * comparison would split one row into several; half a card is small enough to keep two
 * rows apart and large enough to forgive a sloppy drag.
 */
export function quizSteps(board: BoardDocument, frameId: string): QuizStep[] {
  const cards = board
    .readWidgets()
    .filter(
      (widget) =>
        widget.type === "sticky_note" &&
        widget.parentId === frameId &&
        // The back lives in its own `Y.Text`; `readWidgets` is raw, so ask the text
        // store instead of a `backContent` field that only the snapshot materialises.
        board.textOf(widget.id, backTextKey(widget.id)).trim().length > 0,
    );
  if (!cards.length) return [];

  const smallest = Math.min(...cards.map((card) => card.height));
  const tolerance = Math.max(1, smallest / 2);
  const sorted = [...cards].sort((a, b) => centreY(a) - centreY(b) || a.x - b.x);

  const rows: Widget[][] = [];
  for (const card of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(centreY(card) - centreY(row[0]!)) < tolerance) {
      row.push(card);
    } else {
      rows.push([card]);
    }
  }

  return rows
    .flatMap((row) => row.sort((a, b) => a.x - b.x || a.y - b.y))
    .map((card) => ({ id: card.id, frameId, cardId: card.id }));
}
