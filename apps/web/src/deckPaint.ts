import type { DeckPaint } from "@remo/canvas";
import { useRef } from "react";
import { DECK_THEME_BY_ID } from "@remo/deck";
import { presentationSlides, type BoardDocument } from "@remo/doc";

/**
 * Resolve the room's deck context for a painter (ADR-337, amendment 06.12.2026).
 *
 * The document stores a theme id in `meta.deck_theme` and the order in `presentation`.
 * The painter receives values, not the id: paper, surface and accent are the deck
 * package's table, and `slideIds` is the ordered deck. A room without a theme returns
 * `undefined`, so an ordinary board keeps exactly its old painting.
 *
 * The order can be the implicit "all frames" state (ADR-165); `presentationSlides` owns
 * that rule, so the canvas and the export cannot disagree about which frames are slides.
 */
export function deckPaintFor(board: BoardDocument): DeckPaint | undefined {
  const id = board.meta.get("deck_theme");
  if (!id) return undefined;
  const theme = Object.prototype.hasOwnProperty.call(DECK_THEME_BY_ID, id)
    ? DECK_THEME_BY_ID[id as keyof typeof DECK_THEME_BY_ID]
    : undefined;
  if (!theme) return undefined;
  return {
    paper: theme.paper,
    surface: theme.surface,
    accent: theme.accent,
    slideIds: new Set(presentationSlides(board)),
  };
}

/**
 * The deck context a deck export always has (ADR-337).
 *
 * A room that never chose a theme has no `deck_theme`, but a deck export still has to
 * paint paper rather than the board canvas. The default theme is the deck package's
 * Paper palette, the same fallback the stage uses, so the page and the screen agree.
 */
export function deckPaintOrDefault(board: BoardDocument): DeckPaint {
  const paper = DECK_THEME_BY_ID.paper;
  return (
    deckPaintFor(board) ?? {
      paper: paper.paper,
      surface: paper.surface,
      accent: paper.accent,
      slideIds: new Set(presentationSlides(board)),
    }
  );
}

/**
 * The React cache for `deckPaintFor` (ADR-337).
 *
 * The document is mutable: `board` is the same object across renders, so a `useMemo` on
 * it would never see a theme or order change. A version string built from the two meta
 * values and the resolved slide ids is the dependency React can compare, and the ref
 * keeps the previous context while the document is quiet.
 */
export function useDeckPaint(board: BoardDocument): DeckPaint | undefined {
  const version = [
    board.meta.get("deck_theme") ?? "",
    board.meta.get("presentation_configured") ?? "",
    presentationSlides(board).join("\n"),
  ].join("|");
  const cache = useRef<{ version: string; deck?: DeckPaint }>({ version: "", deck: undefined });
  if (cache.current.version !== version) {
    cache.current = { version, deck: deckPaintFor(board) };
  }
  return cache.current.deck;
}
