import type { DeckPaint, PaintTheme } from "@remo/canvas";
import { DECK_FORMATS, type DeckFormatId } from "@remo/deck";
import { presentationSlides, quizSteps, type BoardDocument } from "@remo/doc";
import {
  type KanbanState,
  type Rect,
  rotatedBounds,
  type StickySide,
  type Widget,
} from "@remo/model";
import type { PdfPageImage } from "../exportPdf";
import { buildPdfFromJpegPages } from "../exportPdf";
import {
  canvasToBlob,
  layoutsFor,
  preloadExportImages,
  renderScope,
  scopeBounds,
  scopeWidgets,
  type ExportImageLookup,
  type ExportRenderResult,
} from "../exportRender";
import type { BoardSettings } from "../settings";

/**
 * The deck handout (ADR-337, BUILD-BRIEF §11).
 *
 * A deck PDF is not a recording of the show: it is one page per slide in deck order,
 * with the page size taken from the deck format and every page rendered as the slide
 * itself. A table is one page with the whole grid; a quiz is one page with the
 * questions only, never one page per card and never the answers. Notes, comments,
 * cursors, grid and frame chrome never reach the page.
 *
 * This module owns the plan (order, box, quiz front) and the render of one page. The
 * export dialog owns progress, cancellation and the job; the PDF wrapper is
 * `exportPdf.ts`.
 */
export interface DeckPagePlan {
  slideId: string;
  slide: Widget;
  /** The world box the page paints: the slide frame, or a whole table grid. */
  box: Rect;
  /** A quiz frame's two-sided cards. They are painted front, never the answers. */
  quizCards: ReadonlySet<string>;
}

/** The page size in points: the deck format halved (ADR-337). */
export function deckPageSize(format: DeckFormatId): { width: number; height: number } {
  const spec = DECK_FORMATS[format];
  return { width: spec.width / 2, height: spec.height / 2 };
}

/** The page raster in device pixels: the format at 2× (1 pt = 2 px). */
export function deckPagePixels(format: DeckFormatId): { width: number; height: number } {
  const spec = DECK_FORMATS[format];
  return { width: spec.width, height: spec.height };
}

/**
 * The cards a page must show front.
 *
 * `quizSteps` is the one quiz order (ADR-326): a quiz is a frame whose direct
 * two-sided stickers have a back. Forcing the front here is a render-time choice; the
 * document keeps the room's revealed answer untouched.
 */
export function deckQuizCards(board: BoardDocument, slide: Widget): ReadonlySet<string> {
  if (slide.type !== "frame") return new Set();
  return new Set(quizSteps(board, slide.id).map((step) => step.cardId));
}

/**
 * The world box one page paints.
 *
 * An on-format frame fills its page exactly, with no export padding (the export
 * painter's 24-unit pad would inset a deck slide by about 2 % in total). A table frame
 * grows to the whole grid because the handout shows the table, not one cell. Everything
 * else uses the ordinary selection bounds, so a sticky slide keeps its breathing room.
 */
export function deckPageBox(
  slide: Widget,
  scoped: readonly Widget[],
  layouts: ReturnType<typeof layoutsFor>,
): Rect | null {
  const tableGrid =
    slide.type === "frame" &&
    slide.layout?.kind === "table" &&
    slide.layout.active !== false &&
    slide.layout.columns.length > 0 &&
    slide.layout.rows.length > 0;
  if (slide.type === "frame" && !tableGrid) return rotatedBounds(slide);
  return scopeBounds(scoped, layouts);
}

/** Every existing slide, in deck order, with the box and quiz front it needs. */
export function planDeckPages(
  board: BoardDocument,
  widgets: readonly Widget[],
  kanbanStates: Record<string, KanbanState>,
): DeckPagePlan[] {
  const layouts = layoutsFor(widgets, kanbanStates);
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const plans: DeckPagePlan[] = [];
  for (const slideId of presentationSlides(board)) {
    const slide = byId.get(slideId);
    if (!slide) continue;
    const scoped = scopeWidgets(widgets, [slideId], "selection");
    const box = deckPageBox(slide, scoped, layouts);
    if (!box) continue;
    plans.push({ slideId, slide, box, quizCards: deckQuizCards(board, slide) });
  }
  return plans;
}

export interface DeckPageRenderInput {
  widgets: Widget[];
  kanbanStates: Record<string, KanbanState>;
  plan: DeckPagePlan;
  format: DeckFormatId;
  settings: BoardSettings;
  theme: PaintTheme;
  /** The deck paper and roles; the page background is the deck paper. */
  deck?: DeckPaint;
  image?: (widget: Widget) => ImageBitmap | null;
  imageUnavailable?: (widget: Widget) => boolean;
  watermark?: string | null;
}

export interface DeckPageRender {
  canvas: HTMLCanvasElement;
  /** The page's exact pixel size, not the picture's. */
  width: number;
  height: number;
  slideId: string;
  box: Rect;
}

/** The picture's painter, rendered wide enough that a small slide is still sharp. */
function pageScale(box: Rect, page: { width: number; height: number }): number {
  return Math.max(2, page.width / Math.max(1, box.width));
}

/**
 * Render one slide onto a page of the exact deck size.
 *
 * The slide is painted by the ordinary export painter (clean: no selection, chrome,
 * grid or comments) and then contained and centred on deck paper. It is never
 * stretched: a 4:3 frame on a 16:9 deck gets paper on the sides, exactly as on stage.
 */
export function renderDeckPage(input: DeckPageRenderInput): DeckPageRender | null {
  const page = deckPagePixels(input.format);
  const picture: ExportRenderResult | null = renderScope({
    widgets: input.widgets,
    kanbanStates: input.kanbanStates,
    selectedIds: [input.plan.slideId],
    scope: "selection",
    settings: input.settings,
    theme: input.theme,
    deck: input.deck,
    frameChrome: false,
    background: "deck-paper",
    scopeBox: input.plan.box,
    side: (widget: Widget): StickySide | null =>
      input.plan.quizCards.has(widget.id) ? "front" : null,
    scale: pageScale(input.plan.box, page),
    image: input.image,
    imageUnavailable: input.imageUnavailable,
    watermark: input.watermark,
  });
  if (!picture) return null;

  const canvas = document.createElement("canvas");
  canvas.width = page.width;
  canvas.height = page.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = input.deck?.paper ?? input.theme.palette.paper;
  ctx.fillRect(0, 0, page.width, page.height);
  const fit = Math.min(page.width / picture.width, page.height / picture.height);
  const width = picture.width * fit;
  const height = picture.height * fit;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    picture.canvas,
    (page.width - width) / 2,
    (page.height - height) / 2,
    width,
    height,
  );
  return { canvas, width: page.width, height: page.height, slideId: input.plan.slideId, box: input.plan.box };
}

/** The JPEG quality of a page; the same value the one-page PDF has always used. */
export const DECK_PDF_JPEG_QUALITY = 0.92;

/** A page that could not be rendered. The dialog names the slide and stays open. */
export class DeckPageError extends Error {
  readonly page: number;
  readonly slideId: string;

  constructor(page: number, slideId: string) {
    super("DECK_PAGE");
    this.name = "DeckPageError";
    this.page = page;
    this.slideId = slideId;
  }
}

export interface DeckPdfInput {
  board: BoardDocument;
  widgets: Widget[];
  kanbanStates: Record<string, KanbanState>;
  /** The deck format, resolved once from `meta.deck_format` by the caller. */
  format: DeckFormatId;
  settings: BoardSettings;
  theme: PaintTheme;
  deck?: DeckPaint;
  creator: string;
  watermark?: string | null;
  signal: AbortSignal;
  /** One-based page and the total, called before each page is painted. */
  onPage: (page: number, total: number) => void;
}

export interface DeckPdfResult {
  blob: Blob;
  pages: number;
  /** Pictures that did not decode; they are in the file as placeholders. */
  failedImages: number;
}

/**
 * Build the whole handout: every page's JPEG, then one PDF with an explicit page size.
 *
 * Cancellation is checked between pages and before the file is assembled, so Cancel
 * stops the work instead of finishing a deck nobody wants. A page failure is wrapped
 * with its slide id; the caller names the slide for the person.
 */
export async function buildDeckPdf(input: DeckPdfInput): Promise<DeckPdfResult> {
  const plans = planDeckPages(input.board, input.widgets, input.kanbanStates);
  if (!plans.length) throw new Error("EMPTY_SCOPE");

  // Every image on every slide is decoded once before the synchronous render loop.
  const images: ExportImageLookup = await preloadExportImages({
    widgets: input.widgets,
    kanbanStates: input.kanbanStates,
    selectedIds: plans.map((plan) => plan.slideId),
    scope: "selection",
    scale: 2,
  });
  input.signal.throwIfAborted();

  const size = deckPageSize(input.format);
  const pages: PdfPageImage[] = [];
  for (const [index, plan] of plans.entries()) {
    input.signal.throwIfAborted();
    input.onPage(index + 1, plans.length);
    try {
      const rendered = renderDeckPage({
        widgets: input.widgets,
        kanbanStates: input.kanbanStates,
        plan,
        format: input.format,
        settings: input.settings,
        theme: input.theme,
        deck: input.deck,
        image: images.image,
        imageUnavailable: images.unavailable,
        watermark: input.watermark,
      });
      if (!rendered) throw new Error("CANVAS_EMPTY");
      const jpeg = await canvasToBlob(
        rendered.canvas,
        "image/jpeg",
        DECK_PDF_JPEG_QUALITY,
      );
      input.signal.throwIfAborted();
      pages.push({
        jpeg: new Uint8Array(await jpeg.arrayBuffer()),
        width: rendered.width,
        height: rendered.height,
        pageWidth: size.width,
        pageHeight: size.height,
      });
    } catch {
      // A cancel after `toBlob` is not a broken page; let the dialog's abort path win.
      input.signal.throwIfAborted();
      throw new DeckPageError(index + 1, plan.slideId);
    }
  }

  return {
    blob: buildPdfFromJpegPages(pages, input.creator),
    pages: pages.length,
    failedImages: images.failed,
  };
}
