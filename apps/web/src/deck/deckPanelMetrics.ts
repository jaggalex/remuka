import { pluralForm, type Lang, type TranslationKey } from "../i18n";
import type { DeckIssue } from "./checkDeck";

/**
 * The deck panel's fixed geometry and copy decisions (ADR-337, BUILD-BRIEF §6–8).
 *
 * The Figma panel is 380 wide, its header 52, its controls 44, its collapsed theme row
 * 35, a sorter card 347 × 88 with a 2 px gap, and the footer 101. The gallery is
 * 720 × 636 with four 156 × 160 cards. These are the measured targets; the stylesheet
 * paints them from local custom properties and this module pins the arithmetic and copy
 * that depend on them.
 */
export const DECK_PANEL_METRICS = {
  width: 380,
  /** Narrow sheet width: the full viewport, so the card is the inner width. */
  widthNarrow: 390,
  headHeight: 52,
  controlsHeight: 44,
  themeCollapsedHeight: 35,
  cardWidth: 347,
  cardWidthNarrow: 357,
  cardHeight: 88,
  cardGap: 2,
  thumbWidth: 128,
  thumbWidth43: 96,
  thumbHeight: 72,
  firstCardTop: 140,
  footerHeight: 101,
  themeRowHeight: 23,
  themeRowPitch: 70,
  themeSwatchWidth: 80,
  themeSwatchHeight: 45,
  themeHintGap: 31,
} as const;

export const DECK_GALLERY_METRICS = {
  width: 720,
  height: 636,
  columns: 4,
  columnsNarrow: 2,
  cardWidth: 156,
  cardHeight: 160,
  gap: 16,
  padding: 20,
  blankHintWidth: 505,
} as const;

/** Where the sorter card at `index` starts, panel-relative; 0 → 140, 6 → 680. */
export function deckCardTop(index: number): number {
  return (
    DECK_PANEL_METRICS.firstCardTop +
    index * (DECK_PANEL_METRICS.cardHeight + DECK_PANEL_METRICS.cardGap)
  );
}

/**
 * How many card tops are above the footer at a panel height. This is the density the
 * acceptance report measures: 7 at both 848 (1440) and 844 (390), never 4.
 */
export function deckVisibleCards(panelHeight: number): number {
  const bottom = panelHeight - DECK_PANEL_METRICS.footerHeight;
  let visible = 0;
  while (deckCardTop(visible) < bottom) visible += 1;
  return visible;
}

/**
 * The header count. The brief says «N слайдов» / «N slides» with a counted noun, and
 * «нет слайдов» / «No slides» for zero — never «Слайд: N».
 */
export function deckHeaderCountText(
  count: number,
  t: (key: TranslationKey) => string,
  slides: (n: number) => string,
): string {
  return count === 0 ? t("deck.count.none") : slides(count);
}

const CHECK_TITLE: Record<0 | 1 | 2, TranslationKey> = {
  0: "deck.check.title.one",
  1: "deck.check.title.few",
  2: "deck.check.title.many",
};

/**
 * «Проверка · 1 замечание / 2 замечания / 5 замечаний».
 *
 * The panel used to show only «Проверка · 2»; the noun is the point of the header.
 */
export function deckCheckTitleKey(lang: Lang, count: number): TranslationKey {
  return CHECK_TITLE[pluralForm(lang, count)];
}

/**
 * One mark per card. The check reports every issue; the sorter has room for the first
 * one only (Figma shows the dot plus one red line), so this keeps the earliest issue in
 * the check's own order for each slide.
 */
export function firstIssueBySlide(
  issues: readonly DeckIssue[],
): Map<string, DeckIssue> {
  const map = new Map<string, DeckIssue>();
  for (const issue of issues) {
    if (!map.has(issue.slideId)) map.set(issue.slideId, issue);
  }
  return map;
}
