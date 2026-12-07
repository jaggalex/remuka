import type { Widget } from "@remo/model";

/**
 * The slide Properties show as a deck slide (ADR-337, BUILD-BRIEF §10).
 *
 * A deck slide is not a kind of object: it is an object that `presentationSlides()`
 * puts in the show. The inspector therefore decides by membership, and only for a
 * single selection. Multi-selection keeps the generic selection panel; an object that
 * is not in the deck keeps its own inspector.
 */
export interface DeckSlideSelection {
  widget: Widget;
  /** Zero-based position in the deck. */
  index: number;
  total: number;
}

export function deckSlideSelection(
  widgets: readonly Widget[],
  selectedIds: readonly string[],
  slides: readonly string[],
): DeckSlideSelection | null {
  if (selectedIds.length !== 1) return null;
  const id = selectedIds[0]!;
  const index = slides.indexOf(id);
  if (index < 0) return null;
  const widget = widgets.find((candidate) => candidate.id === id);
  return widget ? { widget, index, total: slides.length } : null;
}
