import {
  DEFAULT_FONT_FAMILY,
  fitNoteFont,
  layoutRuns,
  layoutWidgetBlocks,
  textCapFor,
  textClipped,
  textFloorFor,
} from "@remo/canvas";
import { DECK_FORMATS, DECK_MARGIN, type DeckFormatId } from "@remo/deck";
import { rotatedBounds, type StickySize, type TextRun, type Widget } from "@remo/model";
import type { TranslationKey } from "../i18n";
import { deckLayoutOf, isSlideOffFormat } from "./deckState";

/**
 * The deck check (ADR-337, BUILD-BRIEF §11).
 *
 * One pure pass over the deck order: the same frame geometry, text layout and font
 * metrics the painter uses, so a warning here is a warning on the stage. The only
 * mutable thing is the off-screen measuring canvas; a caller with a context (a renderer,
 * a test) passes it as `measure`, and a caller without a DOM gets the rules that need no
 * metrics rather than an exception.
 *
 * The rules are the brief's, not a second design review: off-format frame, an object
 * outside its slide frame, text that does not fit, a font below 24, overlapping objects,
 * an empty slide or an image-and-text slide without a picture, and more than 80 words.
 */
export const DECK_MIN_FONT = 24;
export const DECK_MAX_WORDS = 80;

export type DeckIssueKind =
  | "offFormat"
  | "outsideFrame"
  | "textOverflow"
  | "fontTooSmall"
  | "overlap"
  | "emptySlide"
  | "missingImage"
  | "tooManyWords";

export type DeckIssueSeverity = "error" | "warning";

export interface DeckIssue {
  /** Stable across runs: the slide, the rule and the objects it names. */
  id: string;
  slideId: string;
  /** One-based, as the panel and the presenter count slides. */
  slideIndex: number;
  kind: DeckIssueKind;
  severity: DeckIssueSeverity;
  objectIds: string[];
  messageKey: TranslationKey;
  values?: Record<string, string | number>;
}

export interface CheckDeckInput {
  /** Ordered slide ids, exactly `presentationSlides(board)`. */
  slides: readonly string[];
  /**
   * Materialized widgets (`board.snapshot().widgets`), not raw `readWidgets()`: the
   * painter reads text from the snapshot, and a raw widget has no `content` yet.
   */
  widgets: readonly Widget[];
  format: DeckFormatId;
  /**
   * The painter's measuring context. Omitted means the check creates the same one-off
   * scratch canvas the editor uses; `null` in a DOM-less test keeps the metric rules off.
   */
  measure?: CanvasRenderingContext2D | null;
  /** The board's text family, so wrapping matches the painter (ADR-181). */
  fontFamily?: string;
  /** The note size caps the painter uses for Auto text (ADR-216). */
  fontCap?: Partial<Record<StickySize, number>>;
}

export const DECK_ISSUE_ORDER: readonly DeckIssueKind[] = [
  "offFormat",
  "outsideFrame",
  "textOverflow",
  "fontTooSmall",
  "overlap",
  "emptySlide",
  "missingImage",
  "tooManyWords",
];

export const DECK_ISSUE_LABEL: Record<DeckIssueKind, TranslationKey> = {
  offFormat: "deck.check.kind.offFormat",
  outsideFrame: "deck.check.kind.outsideFrame",
  textOverflow: "deck.check.kind.textOverflow",
  fontTooSmall: "deck.check.kind.fontTooSmall",
  overlap: "deck.check.kind.overlap",
  emptySlide: "deck.check.kind.emptySlide",
  missingImage: "deck.check.kind.missingImage",
  tooManyWords: "deck.check.kind.tooManyWords",
};

const MESSAGE_KEY: Record<DeckIssueKind, TranslationKey> = {
  offFormat: "deck.check.offFormat",
  outsideFrame: "deck.check.outsideFrame",
  textOverflow: "deck.check.textOverflow",
  fontTooSmall: "deck.check.fontTooSmall",
  overlap: "deck.check.overlap",
  emptySlide: "deck.check.emptySlide",
  missingImage: "deck.check.missingImage",
  tooManyWords: "deck.check.tooManyWords",
};

/** Structural breakage is an error; a readability prompt is a warning. */
const SEVERITY: Record<DeckIssueKind, DeckIssueSeverity> = {
  offFormat: "warning",
  outsideFrame: "error",
  textOverflow: "error",
  fontTooSmall: "warning",
  overlap: "warning",
  emptySlide: "warning",
  missingImage: "warning",
  tooManyWords: "warning",
};

/** Half a canvas unit: touching edges are not an overlap, and rounding is not a bug. */
const EPSILON = 0.5;

interface Tree {
  byId: Map<string, Widget>;
  children: Map<string, Widget[]>;
}

interface SlideInfo {
  index: number;
  widget: Widget;
}

/** The off-screen context, created once and only when a rule needs it. */
let scratch: CanvasRenderingContext2D | null | undefined;

function defaultMeasureContext(): CanvasRenderingContext2D | null {
  if (scratch !== undefined) return scratch;
  if (typeof document === "undefined") {
    scratch = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  scratch = canvas.getContext("2d");
  return scratch;
}

function indexWidgets(widgets: readonly Widget[]): Tree {
  const byId = new Map<string, Widget>();
  const children = new Map<string, Widget[]>();
  for (const widget of widgets) {
    byId.set(widget.id, widget);
    if (!widget.parentId) continue;
    const siblings = children.get(widget.parentId);
    if (siblings) siblings.push(widget);
    else children.set(widget.parentId, [widget]);
  }
  return { byId, children };
}

/** Every descendant in paint order, with a guard against a malformed parent cycle. */
function descendantsOf(id: string, tree: Tree): Widget[] {
  const seen = new Set<string>();
  const out: Widget[] = [];
  const visit = (parentId: string): void => {
    for (const child of tree.children.get(parentId) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      visit(child.id);
    }
  };
  visit(id);
  return out;
}

/**
 * The objects a slide paints. A frame's own body is paper, not content, so it is not
 * checked against itself; any other widget is both the slide and its own content.
 */
function slideContent(slide: Widget, tree: Tree): Widget[] {
  const out = slide.type === "frame" ? [] : [slide];
  for (const child of descendantsOf(slide.id, tree)) {
    if (child.type === "connector") continue;
    out.push(child);
  }
  return out;
}

function boxOf(widget: Widget): { x: number; y: number; width: number; height: number } {
  return {
    x: widget.x - widget.width / 2,
    y: widget.y - widget.height / 2,
    width: widget.width,
    height: widget.height,
  };
}

/** The runs the painter reads for this widget, never the stored copy of a derived field. */
function runsOf(widget: Widget): TextRun[] {
  if (widget.runs?.length) return widget.runs;
  const text = widget.type === "text" ? (widget.title ?? widget.content ?? "") : (widget.content ?? "");
  return text ? [{ text }] : [];
}

function textOf(widget: Widget): string {
  if (widget.type === "card") return widget.title ?? widget.content ?? "";
  if (
    widget.type === "text" ||
    widget.type === "sticky_note" ||
    widget.type === "shape"
  ) {
    return runsOf(widget)
      .map((run) => run.text)
      .join("");
  }
  return "";
}

function hasText(widget: Widget): boolean {
  return textOf(widget).trim() !== "";
}

function objectName(widget: Widget): string {
  const text = textOf(widget).replace(/\s+/gu, " ").trim();
  const label = text || widget.name?.trim() || widget.id;
  return [...label].length > 44 ? `${[...label].slice(0, 44).join("")}…` : label;
}

/** Is this object something a person would see on an otherwise empty slide? */
function isMeaningful(widget: Widget): boolean {
  switch (widget.type) {
    case "image":
      return Boolean(widget.fileId);
    case "frame":
    case "connector":
    case "group":
      return false;
    case "text":
    case "sticky_note":
    case "card":
      return hasText(widget);
    case "shape":
      return true;
    default:
      return true;
  }
}

/**
 * Deck points per canvas unit for a slide.
 *
 * A frame is authored at deck scale, so one canvas unit is one deck point. A sticky, a
 * card or any other widget used as a slide is fitted into the safe area by the stage:
 * its 16-unit text can be 74 deck points, and a raw comparison with 24 would be wrong.
 */
function slideScale(slide: Widget, format: DeckFormatId): number {
  if (slide.type === "frame") return 1;
  if (slide.width <= 0 || slide.height <= 0) return 1;
  const spec = DECK_FORMATS[format];
  const width = spec.width - DECK_MARGIN * 2;
  const height = spec.height - DECK_MARGIN * 2;
  return Math.min(width / slide.width, height / slide.height);
}

/**
 * The font the painter actually uses. A text box takes its explicit size or the
 * painter's 16 default; a note or a shape may Auto-fit, so its size is measured with the
 * same cap and floor as the painter.
 */
function paintedFontSize(
  ctx: CanvasRenderingContext2D | null,
  widget: Widget,
  family: string,
  fontCap: Partial<Record<StickySize, number>> | undefined,
): number | null {
  if (widget.type === "text") {
    if (widget.style?.fontSize !== undefined) return widget.style.fontSize;
    if (widget.lines?.length && ctx) {
      return layoutWidgetBlocks(ctx, widget, boxOf(widget), 16, family)?.size ?? 16;
    }
    return 16;
  }
  if (widget.type !== "sticky_note" && widget.type !== "shape") return null;
  if (widget.style?.fontSize !== undefined) return widget.style.fontSize;
  if (!ctx) return null;
  const cap = textCapFor(widget, fontCap);
  if (widget.lines?.length) {
    return layoutWidgetBlocks(ctx, widget, boxOf(widget), cap, family)?.size ?? null;
  }
  const runs = runsOf(widget);
  if (!runs.length) return null;
  return fitNoteFont(ctx, runs, widget.width, widget.height, cap, textFloorFor(widget), family);
}

/**
 * Whether the text leaves its box. Plain free text has its own painter path (full width,
 * 1.28 line height); a note, a shape and block text go through the shared fitter.
 */
function textOverflows(
  ctx: CanvasRenderingContext2D | null,
  widget: Widget,
  family: string,
  fontCap: Partial<Record<StickySize, number>> | undefined,
): boolean {
  if (!ctx || widget.width <= 0 || widget.height <= 0 || !hasText(widget)) return false;
  if (widget.type === "text" && !widget.lines?.length) {
    const size = widget.style?.fontSize ?? 16;
    const lines = layoutRuns(ctx, runsOf(widget), widget.width, size, family);
    // The painter's line box is 1.28 em, but the ink is one em tall: the first and last
    // half-leading may hang outside a tight layout box (the 88 title in a 96 box is
    // one line, not an overflow). Only ink past the box counts.
    const lineHeight = size * 1.28;
    return (lines.length - 1) * lineHeight + size > widget.height + EPSILON;
  }
  if (widget.type !== "text" && widget.type !== "sticky_note" && widget.type !== "shape") {
    return false;
  }
  const cap =
    widget.type === "text" ? (widget.style?.fontSize ?? 16) : textCapFor(widget, fontCap);
  return textClipped(widget, cap, family, ctx) === true;
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x + EPSILON < b.x + b.width &&
    b.x + EPSILON < a.x + a.width &&
    a.y + EPSILON < b.y + b.height &&
    b.y + EPSILON < a.y + a.height
  );
}

function contains(
  outer: { x: number; y: number; width: number; height: number },
  inner: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.x + inner.width <= outer.x + outer.width + EPSILON &&
    inner.y + inner.height <= outer.y + outer.height + EPSILON
  );
}

function isAncestor(ancestor: Widget, widget: Widget, byId: Map<string, Widget>): boolean {
  const seen = new Set<string>();
  let parentId = widget.parentId;
  while (parentId && !seen.has(parentId)) {
    if (parentId === ancestor.id) return true;
    seen.add(parentId);
    parentId = byId.get(parentId)?.parentId ?? null;
  }
  return false;
}

/** A layout plate is backing, not a second content box: text sits on it by design. */
function isPlate(widget: Widget): boolean {
  const fill = widget.style?.fillColor;
  return (
    widget.type === "shape" && (fill === "deck-surface" || fill === "deck-accent")
  );
}

function issue(
  slide: SlideInfo,
  kind: DeckIssueKind,
  objectIds: string[],
  values?: Record<string, string | number>,
): DeckIssue {
  return {
    id: `${slide.widget.id}:${kind}:${objectIds.join("+") || "slide"}`,
    slideId: slide.widget.id,
    slideIndex: slide.index,
    kind,
    severity: SEVERITY[kind],
    objectIds,
    messageKey: MESSAGE_KEY[kind],
    ...(values ? { values } : {}),
  };
}

function round(value: number): number {
  return Math.round(value);
}

/**
 * Run every rule once, in deck order.
 *
 * The check is a read: it never writes geometry, order or text. A warning is a prompt
 * for a person (or an agent) to look at the slide, not an automatic correction.
 */
export function checkDeck(input: CheckDeckInput): DeckIssue[] {
  const tree = indexWidgets(input.widgets);
  const family = input.fontFamily ?? DEFAULT_FONT_FAMILY;
  const ctx = input.measure === undefined ? defaultMeasureContext() : input.measure;
  const issues: DeckIssue[] = [];

  input.slides.forEach((slideId, index) => {
    const widget = tree.byId.get(slideId);
    if (!widget) return;
    const slide: SlideInfo = { index: index + 1, widget };
    const content = slideContent(widget, tree);
    const visible = content.filter((child) => child.type !== "group" && child.type !== "connector");
    const scale = slideScale(widget, input.format);

    if (isSlideOffFormat(widget, input.format)) {
      issues.push(issue(slide, "offFormat", [widget.id]));
    }

    if (widget.type === "frame") {
      const frameBox = boxOf(widget);
      for (const child of visible) {
        const bounds = rotatedBounds(child);
        if (!contains(frameBox, bounds)) {
          issues.push(
            issue(slide, "outsideFrame", [child.id], {
              name: objectName(child),
              x: round(bounds.x),
              y: round(bounds.y),
              width: round(bounds.width),
              height: round(bounds.height),
            }),
          );
        }
      }
    }

    for (const child of visible) {
      if (!hasText(child)) continue;
      const size = paintedFontSize(ctx, child, family, input.fontCap);
      const deckSize = size === null ? null : size * scale;
      if (deckSize !== null && deckSize < DECK_MIN_FONT) {
        issues.push(
          issue(slide, "fontTooSmall", [child.id], {
            name: objectName(child),
            size: Math.round(deckSize * 100) / 100,
          }),
        );
      }
      if (textOverflows(ctx, child, family, input.fontCap)) {
        issues.push(issue(slide, "textOverflow", [child.id], { name: objectName(child) }));
      }
    }

    for (let first = 0; first < visible.length; first += 1) {
      const a = visible[first]!;
      if (a.width <= 0 || a.height <= 0) continue;
      const aBox = rotatedBounds(a);
      for (let second = first + 1; second < visible.length; second += 1) {
        const b = visible[second]!;
        if (b.width <= 0 || b.height <= 0) continue;
        if (isAncestor(a, b, tree.byId) || isAncestor(b, a, tree.byId)) continue;
        const bBox = rotatedBounds(b);
        if (!overlaps(aBox, bBox)) continue;
        // A surface plate is the backing of the text inside it, not a collision.
        if ((isPlate(a) && contains(aBox, bBox)) || (isPlate(b) && contains(bBox, aBox))) {
          continue;
        }
        issues.push(
          issue(slide, "overlap", [a.id, b.id], {
            first: objectName(a),
            second: objectName(b),
          }),
        );
      }
    }

    const meaningful = [widget, ...content].some(isMeaningful);
    if (!meaningful) issues.push(issue(slide, "emptySlide", [widget.id]));

    if (widget.type === "frame" && deckLayoutOf(widget)?.id === "image_text") {
      const picture = content.some((child) => child.type === "image" && Boolean(child.fileId));
      if (!picture) issues.push(issue(slide, "missingImage", [widget.id]));
    }

    const words = content
      .map(textOf)
      .join(" ")
      .trim()
      .split(/\s+/u)
      .filter(Boolean).length;
    if (words > DECK_MAX_WORDS) {
      issues.push(issue(slide, "tooManyWords", [widget.id], { count: words }));
    }
  });

  return issues;
}
