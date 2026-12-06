/**
 * Types for `@remo/deck` (ADR-337).
 *
 * The runtime is `index.mjs` with `deck-data.mjs`: sync has no build step, so one plain
 * module serves the server, the web app and tests. Every box is centre-anchored like a
 * widget (ADR-001); its `x`/`y` is the centre, not the top-left corner.
 */

export type DeckFormatId = "16:9" | "4:3";

export interface DeckFormat {
  readonly id: DeckFormatId;
  readonly width: number;
  readonly height: number;
}

export declare const DECK_FORMATS: Readonly<Record<DeckFormatId, DeckFormat>>;
export declare const DECK_FORMAT_IDS: readonly DeckFormatId[];

export type DeckThemeId = "paper" | "chalk" | "mint" | "peach" | "graphite" | "ink";

/** RU is the source language; EN is the translation (AGENTS rule 5). */
export interface DeckLabel {
  readonly ru: string;
  readonly en: string;
}

export interface DeckTheme {
  readonly id: DeckThemeId;
  /** The slide paper. */
  readonly paper: string;
  /** Columns and the quote backing. */
  readonly surface: string;
  /** Large text only: 56 px and above. */
  readonly accent: string;
  readonly name: Readonly<DeckLabel>;
}

export declare const DECK_THEMES: readonly DeckTheme[];
export declare const DECK_THEME_BY_ID: Readonly<Record<DeckThemeId, DeckTheme>>;

export declare const DECK_MARGIN: 120;

export declare const DECK_GRID: Readonly<{
  columns: 12;
  gap: 24;
  width: Readonly<Record<DeckFormatId, number>>;
}>;

export declare const TYPE_SCALE: Readonly<{
  title: 88;
  subtitle: 56;
  body: 40;
  caption: 28;
  bigNumber: 240;
  sectionNumber: 120;
}>;

export type DeckLayoutId =
  | "title"
  | "section"
  | "title_text"
  | "bullets"
  | "two_columns"
  | "image_text"
  | "big_number"
  | "quote";

export type DeckSlotType = "text" | "markdown" | "number" | "bullets" | "image";

export type DeckStyleRole =
  | "title"
  | "subtitle"
  | "body"
  | "caption"
  | "accent"
  | "surface"
  | "image";

/**
 * A layout role, not a resolved colour. `deck-accent` and `deck-surface` are resolved
 * from `meta.deck_theme` by the render context (ADR-337 amendment 06.12.2026).
 */
export interface DeckRoleStyle {
  readonly role: DeckStyleRole;
  readonly fontSize?: number;
  readonly color?: "deck-accent";
  readonly fillColor?: "deck-surface";
  readonly textAlign?: "left" | "center" | "right";
  readonly textVAlign?: "top" | "middle" | "bottom";
}

export interface DeckSlot {
  readonly name: string;
  readonly type: DeckSlotType;
  /** Characters for text/number, item count for bullets, alt length for image. */
  readonly max?: number;
  /** Item count floor for bullets. */
  readonly min?: number;
  /** Characters per bullet. */
  readonly itemMax?: number;
  /** Markdown line budget. */
  readonly maxLines?: number;
  readonly required: boolean;
  readonly style: Readonly<DeckRoleStyle>;
}

/** A box as a fraction of the content area inside the 120 px margin. */
export interface DeckFraction {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Generated content that is not a user-filled slot: surface plates and the quote mark. */
export interface DeckDecoration {
  readonly name: string;
  readonly type: "shape" | "text";
  readonly content?: string;
  readonly style: Readonly<DeckRoleStyle>;
  readonly box: DeckFraction;
}

export interface DeckLayout {
  readonly id: DeckLayoutId;
  readonly name: Readonly<DeckLabel>;
  readonly slots: readonly DeckSlot[];
  readonly decor: readonly DeckDecoration[];
  /** Every content and decoration box, keyed by its slot/decor name. */
  readonly boxes: Readonly<Record<string, DeckFraction>>;
  readonly boxes43: Readonly<Record<string, DeckFraction>>;
}

export declare const DECK_LAYOUTS: readonly DeckLayout[];
export declare const DECK_LAYOUT_BY_ID: Readonly<Record<DeckLayoutId, DeckLayout>>;

export interface DeckImageSlot {
  fileId: string;
  alt: string;
}

/** The values a caller fills; a slot is absent or blank when it is not provided. */
export interface DeckSlideSlots {
  title?: string;
  subtitle?: string;
  number?: string | number;
  body?: string;
  bullets?: readonly string[];
  leftHeading?: string;
  left?: string;
  rightHeading?: string;
  right?: string;
  image?: DeckImageSlot;
  value?: string | number;
  label?: string;
  note?: string;
  quote?: string;
  author?: string;
}

export interface DeckOrigin {
  x: number;
  y: number;
}

export interface DeckBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeckWidgetStyle {
  fontSize?: number;
  color?: "deck-accent";
  fillColor?: "deck-surface";
  textAlign?: "left" | "center" | "right";
  textVAlign?: "top" | "middle" | "bottom";
}

/** One ordinary widget a slide is made of, in plan coordinates. */
export interface DeckWidget extends DeckBox {
  /** The layout slot or decoration that produced this widget. */
  slot: string;
  type: "text" | "image" | "shape";
  content?: string;
  markdown?: string;
  fileId?: string;
  alt?: string;
  shapeKind?: "rectangle";
  style: DeckWidgetStyle;
}

export interface DeckSlide {
  readonly layout: DeckLayoutId;
  readonly name: Readonly<DeckLabel>;
  readonly format: DeckFormatId;
  readonly themeId: DeckThemeId;
  /** The frame box; pass its `x`/`y` straight to `board.item.create`. */
  readonly frame: DeckBox;
  /** Decorations first, then content, so array order is paint order. */
  readonly children: DeckWidget[];
}

export interface BuildSlideInput {
  layout: DeckLayoutId | DeckLayout;
  slots?: DeckSlideSlots;
  /** Default `"16:9"`, the deck default in ADR-337. */
  format?: DeckFormatId;
  /** Default `"paper"`, the first theme in the table. */
  themeId?: DeckThemeId;
  /** The frame centre; defaults to the format centre (a slide at the origin). */
  origin?: DeckOrigin;
}

export declare function buildSlide(input: BuildSlideInput): DeckSlide;

export interface DeckIssue {
  code: string;
  /** `null` only for `SLIDE_EMPTY`, which belongs to the slide rather than one slot. */
  slot: string | null;
  message: string;
}

export declare function checkSlide(input: {
  layout: DeckLayoutId | DeckLayout;
  slots?: DeckSlideSlots;
}): DeckIssue[];

export interface NextSlidePositionInput {
  /** Existing slide frames, centre-anchored like every widget. */
  frames?: readonly DeckBox[];
  width: number;
  height: number;
  gap?: number;
}

/** A centre-anchored position for the next slide; pass it as `buildSlide`'s `origin`. */
export declare function nextSlidePosition(input: NextSlidePositionInput): DeckOrigin;

export declare function boxesFor(
  layout: DeckLayoutId | DeckLayout,
  format: DeckFormatId,
): Record<string, DeckBox>;

export declare class DeckError extends Error {
  code: string;
  constructor(code: string, message: string);
}
