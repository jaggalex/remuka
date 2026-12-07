import type { Widget } from "@remo/model";

/**
 * The deck's render context (ADR-337, amendment 06.12.2026).
 *
 * A deck theme is not a UI theme and not a fill stored on an object: paper, surface and
 * accent are values the painter receives from `meta.deck_theme`. A slide frame gets the
 * paper as its body and its children resolve their ground against it; the two role
 * strings `deck-accent`/`deck-surface` are resolved here, once, before the ordinary
 * painters see a widget.
 *
 * `slideIds` is the deck order. It is a render input, not a widget field: the same frame
 * is an ordinary frame when it is not in the deck.
 */
export interface DeckPaint {
  readonly paper: string;
  readonly surface: string;
  readonly accent: string;
  readonly slideIds: ReadonlySet<string>;
}

/**
 * Replace the deck roles with the theme's values, leaving the document untouched.
 *
 * A widget without a style, or with no deck role, is returned as the same object so a
 * painter loop does not allocate for every ordinary object. A client that does not know
 * the role would otherwise hand `"deck-accent"` to Canvas as a CSS colour, which paints
 * nothing; resolving here keeps one place responsible for the mapping.
 */
export function resolveDeckStyle(
  widget: Widget,
  deck: DeckPaint,
): Widget {
  const style = widget.style;
  if (!style) return widget;
  const color = style.color === "deck-accent" ? deck.accent : style.color;
  const fillColor =
    style.fillColor === "deck-surface"
      ? deck.surface
      : style.fillColor === "deck-accent"
        ? deck.accent
        : style.fillColor;
  if (color === style.color && fillColor === style.fillColor) return widget;
  return {
    ...widget,
    style: {
      ...style,
      ...(color !== undefined ? { color } : {}),
      ...(fillColor !== undefined ? { fillColor } : {}),
    },
  };
}
