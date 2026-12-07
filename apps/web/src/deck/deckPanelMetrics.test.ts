import { describe, expect, it } from "vitest";
import {
  DECK_GALLERY_METRICS,
  DECK_PANEL_METRICS,
  deckCardTop,
  deckCheckTitleKey,
  deckHeaderCountText,
  deckVisibleCards,
  firstIssueBySlide,
} from "./deckPanelMetrics";
import type { DeckIssue } from "./checkDeck";

/**
 * The acceptance report measures the panel by numbers: first card 140, card 88,
 * pitch 90, 7 cards visible at both 1440 and 390, gallery 720 × 636 with 156 × 160
 * cards. These pure functions are the product side of that contract; `deck-panel.css`
 * and `deck-gallery.css` paint the same numbers from their local custom properties.
 */
describe("deck panel metrics", () => {
  it("states the measured Figma geometry in one place", () => {
    expect(DECK_PANEL_METRICS).toMatchObject({
      width: 380,
      cardWidth: 347,
      cardHeight: 88,
      cardGap: 2,
      thumbWidth: 128,
      thumbWidth43: 96,
      thumbHeight: 72,
      footerHeight: 101,
      themeRowHeight: 23,
      themeRowPitch: 70,
      themeSwatchWidth: 80,
      themeSwatchHeight: 45,
      themeHintGap: 31,
    });
    expect(DECK_GALLERY_METRICS).toMatchObject({
      width: 720,
      height: 636,
      columns: 4,
      cardWidth: 156,
      cardHeight: 160,
      gap: 16,
      padding: 20,
    });
  });

  it("starts the first card at panel-relative 140 and keeps the 90 px pitch", () => {
    expect(deckCardTop(0)).toBe(140);
    expect(deckCardTop(1)).toBe(230);
    expect(deckCardTop(6)).toBe(680);
  });

  it("fits 7 cards above the footer at both the 1440 and 390 sheet heights", () => {
    expect(deckVisibleCards(848)).toBe(7);
    expect(deckVisibleCards(844)).toBe(7);
    expect(deckVisibleCards(900)).toBe(8);
  });

  it("uses counted header copy and the no-slides phrase", () => {
    const t = (key: string) => (key === "deck.count.none" ? "нет слайдов" : key);
    expect(deckHeaderCountText(0, t, () => "unused")).toBe("нет слайдов");
    expect(deckHeaderCountText(8, t, (n) => `${n} слайдов`)).toBe("8 слайдов");
  });

  it("marks a slide with its first check issue", () => {
    const issue = (id: string, slideId: string, kind: DeckIssue["kind"]) =>
      ({ id, slideId, kind }) as DeckIssue;
    const map = firstIssueBySlide([
      issue("a", "slide-1", "textOverflow"),
      issue("b", "slide-1", "offFormat"),
      issue("c", "slide-2", "missingImage"),
    ]);
    expect(map.get("slide-1")?.id).toBe("a");
    expect(map.get("slide-2")?.kind).toBe("missingImage");
    expect(map.has("slide-3")).toBe(false);
  });

  it("names the check header with the Russian plural form", () => {
    expect(deckCheckTitleKey("ru", 1)).toBe("deck.check.title.one");
    expect(deckCheckTitleKey("ru", 2)).toBe("deck.check.title.few");
    expect(deckCheckTitleKey("ru", 5)).toBe("deck.check.title.many");
    expect(deckCheckTitleKey("ru", 11)).toBe("deck.check.title.many");
    expect(deckCheckTitleKey("ru", 21)).toBe("deck.check.title.one");
    expect(deckCheckTitleKey("en", 1)).toBe("deck.check.title.one");
    expect(deckCheckTitleKey("en", 2)).toBe("deck.check.title.many");
  });
});
