import {
  DECK_FORMATS,
  DECK_LAYOUTS,
  DECK_THEME_BY_ID,
  type DeckFormatId,
  type DeckLayout,
  type DeckTheme,
  type DeckThemeId,
} from "@remo/deck";
import { slideLabel, type BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import type { TranslationKey } from "../i18n";

/**
 * The deck panel's pure state (ADR-337).
 *
 * The room stores two deck values in `meta`, not on the slide: `deck_format` and
 * `deck_theme`. A missing value is the default rather than an error, so an old room
 * opens as a 16:9 paper deck. Everything that can be decided without the DOM lives
 * here and is tested beside this file.
 */

/** Kinds that can be a slide: a line between objects is not something to show by itself. */
export const SLIDE_KINDS: ReadonlySet<Widget["type"]> = new Set([
  "frame",
  "sticky_note",
  "text",
  "card",
  "kanban",
  "shape",
  "image",
  "stamp",
  "timer",
  "group",
]);

/** How an object with no name, title or text is called in the slide lists. */
export const SLIDE_TYPE_NAMES: Partial<Record<Widget["type"], TranslationKey>> = {
  frame: "tool.frame",
  sticky_note: "tool.sticky",
  text: "tool.text",
  card: "tool.card",
  kanban: "tool.kanban",
  shape: "tool.shape",
  image: "tool.image",
};

export function deckFormatOf(board: BoardDocument): DeckFormatId {
  const value = board.meta.get("deck_format");
  if (value && Object.prototype.hasOwnProperty.call(DECK_FORMATS, value)) {
    return value as DeckFormatId;
  }
  return "16:9";
}

export function deckThemeOf(board: BoardDocument): DeckThemeId {
  const value = board.meta.get("deck_theme");
  if (value && Object.prototype.hasOwnProperty.call(DECK_THEME_BY_ID, value)) {
    return value as DeckThemeId;
  }
  return "paper";
}

/** The layout a created slide was named after, or `null` for an arbitrary slide. */
export function deckLayoutOf(widget: Widget): DeckLayout | null {
  if (widget.type !== "frame" || !widget.name) return null;
  const name = widget.name.trim();
  return DECK_LAYOUTS.find((layout) => layout.name.ru === name || layout.name.en === name) ?? null;
}

/**
 * A frame that is not the deck size cannot sit on the stage without being fitted.
 *
 * Only a frame has a size of its own to compare: a sticky or a card is fitted into the
 * deck format by the stage and is not “off-format” (ADR-337).
 */
export function isSlideOffFormat(widget: Widget, format: DeckFormatId): boolean {
  if (widget.type !== "frame") return false;
  const spec = DECK_FORMATS[format];
  return Math.round(widget.width) !== spec.width || Math.round(widget.height) !== spec.height;
}

/** The visible name of a theme in the interface language (the table is deck data). */
export function deckThemeName(theme: DeckTheme, lang: "ru" | "en"): string {
  return theme.name[lang];
}

/** Objects selected on the canvas that can join the deck and are not slides yet. */
export function addableSelection(
  selectedIds: readonly string[],
  slides: ReadonlySet<string>,
  byId: ReadonlyMap<string, Widget>,
): string[] {
  return selectedIds.filter((id) => {
    const widget = byId.get(id);
    return Boolean(widget) && !slides.has(id) && SLIDE_KINDS.has(widget!.type);
  });
}


/**
 * A created slide is named after its layout so `deckLayoutOf` can still read it.
 * The sorter shows its content title instead of repeating the layout name; a slide
 * the author named explicitly keeps that name.
 */
export function slideDisplayName(
  widget: Widget,
  widgets: readonly Widget[],
  lang: "ru" | "en",
): string | null {
  const layout = deckLayoutOf(widget);
  if (!layout || slideLabel(widget) !== layout.name[lang]) return null;
  const title = widgets.find(
    (child) =>
      child.parentId === widget.id &&
      ["title", "quote", "value", "label", "body"].includes(child.name ?? ""),
  );
  const text = (title?.content ?? title?.title ?? "").trim();
  if (!text) return null;
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}
