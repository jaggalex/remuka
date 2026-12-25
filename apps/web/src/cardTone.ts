import type { BoardDocument } from "@remo/doc";
import { setCardFill } from "@remo/doc";
import { cardFillFor, type KanbanState, type Widget } from "@remo/model";
import { sharedFillLevel, toneColor } from "./object-panel/colorWindowData";

/** The colour a card is painted with: its own, or the one its column gives (ADR-267 §2.1). */
export function paintedCardFill(card: Widget, kanbans: Record<string, KanbanState>): string {
  const own = card.style?.fillColor;
  if (own) return own;
  const state = card.parentId ? kanbans[card.parentId] : undefined;
  const column = state?.columns.find((entry) => entry.id === state.cards[card.id]?.columnId);
  return cardFillFor(column?.accent);
}

/**
 * Keys 1–7 on cards (ADR-127, ADR-367): the tone, in the row the cards already show, as
 * each card's own colour. All of them in one undo step.
 */
export function paintCards(
  board: BoardDocument,
  cards: readonly Widget[],
  toneIndex: number,
  kanbans: Record<string, KanbanState>,
): void {
  const hex = toneColor(toneIndex, sharedFillLevel(cards.map((card) => paintedCardFill(card, kanbans))));
  if (hex) board.transact(() => cards.forEach((card) => setCardFill(board, card.id, hex)));
}
