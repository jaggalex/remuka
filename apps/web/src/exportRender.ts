import {
  type DeckPaint,
  drawKanban,
  drawTable,
  drawWidget,
  type ImageVariant,
  imageFieldsOf,
  imageVariantFallbacks,
  imageVariantFor,
  type KanbanLayout,
  kanbanGroundOf,
  kanbanWidgetForLayout,
  layoutKanban,
  layoutTable,
  type PaintTheme,
  resolveDeckStyle,
} from "@remo/canvas";
import { colorForAccount } from "@remo/doc";
import {
  ink,
  type KanbanState,
  paintOrder,
  type Rect,
  rotatedBounds,
  type StickySide,
  type Widget,
} from "@remo/model";
import { internalConnectors, placementOfCard } from "./canvasGeometry";
import { pinWorld } from "./commentGeometry";
import type { CommentAnchor } from "./commentsApi";
import { boardImageCache, type ImageCache } from "./imageCache";
import type { BoardSettings } from "./settings";

/**
 * Export scope and rendering (ADR-071).
 *
 * The canvas on screen paints selection, drag ghosts and a grid, all of which are
 * chrome: an exported picture must contain only the board. This module reuses the same
 * `drawWidget`/`drawKanban` painters as the product, so an export cannot drift away
 * from what the person sees, and adds the one thing the screen does not have — a
 * camera and a canvas sized to the chosen scope.
 *
 * `deck` is one page per slide (ADR-337), not a widget set: the dialog resolves the
 * deck through `presentationSlides` and renders each slide with the `selection` scope,
 * so this renderer never needs a third rule.
 */
export type ExportScope = "selection" | "frame" | "board" | "deck";

export {
  buildPdfFromJpeg,
  buildPdfFromJpegPages,
  type PdfPageImage,
} from "./exportPdf";

/**
 * The comment shape an export needs (ADR-114). Kept structural so the renderer does not
 * depend on the comments client; the dialog passes the server DTO as-is.
 */
export interface ExportCommentThread {
  id: string;
  anchor: CommentAnchor;
  resolvedAt: string | null;
  /** The author's account, so the pin carries the same colour as on the canvas (ADR-267). */
  createdBy?: string | null;
  comments: Array<{
    authorName: string;
    body: string;
    deletedAt?: string | null;
  }>;
}

export interface ExportRenderInput {
  widgets: Widget[];
  kanbanStates: Record<string, KanbanState>;
  selectedIds: readonly string[];
  scope: ExportScope;
  settings: BoardSettings;
  theme: PaintTheme;
  /** The deck paper and roles (ADR-337); absent for a board without a deck theme. */
  deck?: DeckPaint;
  /**
   * A deck stage paints a slide without the frame's border and name label (ADR-337).
   * Default true keeps the board and the exported picture exactly as before.
   */
  frameChrome?: boolean;
  /**
   * What the picture's background is: the board's canvas (the existing export), the
   * deck paper for a slide, or nothing for a caller that composes the paper itself.
   */
  background?: "canvas" | "deck-paper" | "transparent";
  /**
   * The exact world box to paint. An export derives it from the scope; the stage needs
   * one table cell plus its headers, so it names the crop instead.
   */
  scopeBox?: Rect;
  /**
   * The side of a two-sided note to paint (ADR-326): a quiz step shows the question or
   * its answer without writing the revealed side into the document.
   */
  side?: (widget: Widget) => StickySide | null;
  /** Device pixels per world unit. Two is enough for a sharp PNG and a readable PDF. */
  scale?: number;
  /** Unresolved threads to print as numbered pins and a legend (ADR-114). */
  comments?: ExportCommentThread[];
  /** Off leaves the picture exactly as before. */
  includeComments?: boolean;
  commentsTitle?: string;
  commentPointLabel?: string;
  /**
   * The decoded picture for an image object (ADR-249). An export takes the same
   * callback as the screen, after `preloadExportImages` has filled the cache.
   */
  image?: (widget: Widget) => ImageBitmap | null;
  imageUnavailable?: (widget: Widget) => boolean;
  /**
   * The stand's watermark, repeated across the picture (`spec/stage.md` §5). `null` or
   * absent leaves the export exactly as before; PNG and PDF share this canvas, so one
   * painter marks both.
   */
  watermark?: string | null;
}

export interface ExportRenderResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** World box that was painted, useful for the dialog's object count copy. */
  box: Rect;
  objects: number;
}

/** How long an export waits for pictures before it draws placeholders (§6.1). */
export const EXPORT_IMAGE_TIMEOUT_MS = 15_000;

export interface ExportImageLookup {
  /** The decoded picture, or null when it did not arrive in time. */
  image: (widget: Widget) => ImageBitmap | null;
  /** True for a picture the cache tried and failed to load. */
  unavailable: (widget: Widget) => boolean;
  /** How many pictures had no bitmap when the wait ended. */
  failed: number;
}

/** The variant an export needs: the object's size in final device pixels. */
function exportVariant(widget: Widget, scale: number): ImageVariant {
  return imageVariantFor(widget.width * scale, widget.height * scale, 1);
}

/**
 * Fill the cache before painting the scope.
 *
 * An export is synchronous: once `renderScope` starts, a picture that is not decoded
 * cannot appear later. So the visible (in fact, the scoped) images are requested first,
 * with the export's own variant, and the wait is bounded: a slow or missing file
 * becomes a placeholder and the picture is still produced. `spec/images.md` §6.1.
 */
export async function preloadExportImages(
  input: Pick<ExportRenderInput, "widgets" | "selectedIds" | "scope" | "kanbanStates" | "scale">,
  cache: ImageCache = boardImageCache,
  timeoutMs: number = EXPORT_IMAGE_TIMEOUT_MS,
): Promise<ExportImageLookup> {
  const scoped = scopeWidgets(input.widgets, input.selectedIds, input.scope);
  const scale = Math.max(0.5, input.scale ?? 2);
  const wanted = new Map<string, { fileId: string; variant: ImageVariant }>();
  for (const widget of scoped) {
    if (widget.type !== "image") continue;
    const { fileId } = imageFieldsOf(widget);
    if (!fileId) continue;
    const variant = exportVariant(widget, scale);
    wanted.set(`${fileId}/${variant}`, { fileId, variant });
  }

  const jobs = [...wanted.values()].map(({ fileId, variant }) => cache.load(fileId, variant));
  if (jobs.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([Promise.allSettled(jobs).then(() => undefined), limit]);
    if (timer != null) clearTimeout(timer);
  }

  const image = (widget: Widget): ImageBitmap | null => {
    if (widget.type !== "image") return null;
    const { fileId } = imageFieldsOf(widget);
    if (!fileId) return null;
    for (const variant of imageVariantFallbacks(exportVariant(widget, scale))) {
      const bitmap = cache.peek(fileId, variant);
      if (bitmap) return bitmap;
    }
    return null;
  };
  const unavailable = (widget: Widget): boolean => {
    if (widget.type !== "image") return false;
    const { fileId } = imageFieldsOf(widget);
    if (!fileId) return true;
    return cache.status(fileId, exportVariant(widget, scale)) === "error";
  };
  const failed = scoped.filter(
    (widget) => widget.type === "image" && !image(widget),
  ).length;
  return { image, unavailable, failed };
}

/** A selected frame or its selected child takes precedence. With no selection, only
 * a room with exactly one frame has an unambiguous frame scope (ADR-301). */
export function frameForSelection(
  widgets: readonly Widget[],
  selectedIds: readonly string[],
): Widget | null {
  if (selectedIds.length === 0) {
    const frames = widgets.filter((widget) => widget.type === "frame");
    return frames.length === 1 ? frames[0]! : null;
  }
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  for (const id of selectedIds) {
    let current = byId.get(id);
    while (current) {
      if (current.type === "frame") return current;
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
  }
  return null;
}

/**
 * Everything the scope covers.
 *
 * A frame and a kanban are containers: selecting one exports its members too, which is
 * what a person means by "this frame". A card is a member of a kanban and has no
 * coordinates of its own, so it only travels with its container.
 *
 * A connector joins the scope when both of its ends do (ADR-138). A line that leaves the
 * frame is left out rather than drawn cut at the edge: a half line says the two objects
 * belong to one picture, and they do not. A line the person selected on its own is still
 * exported — the selection is a statement, not a hint.
 *
 * A deck is not a widget set: `presentationSlides` owns the order and the dialog asks for
 * one `selection` per slide, so the deck scope has nothing to return here.
 */
export function scopeWidgets(
  widgets: readonly Widget[],
  selectedIds: readonly string[],
  scope: ExportScope,
): Widget[] {
  if (scope === "board") return [...widgets];
  if (scope === "deck") return [];
  if (scope === "frame") {
    const frame = frameForSelection(widgets, selectedIds);
    if (!frame) return [];
    return withConnectors(widgets, [frame, ...descendants(widgets, frame.id)]);
  }

  const selected = new Set(selectedIds);
  if (!selected.size) return [];
  for (const id of selectedIds) {
    for (const child of descendants(widgets, id)) selected.add(child.id);
  }
  return withConnectors(
    widgets,
    widgets.filter((widget) => selected.has(widget.id)),
  );
}

/** The members plus the lines that stay inside them, once each. */
function withConnectors(widgets: readonly Widget[], members: readonly Widget[]): Widget[] {
  const included = new Set(members.map((widget) => widget.id));
  const lines = internalConnectors(widgets, included).filter(
    (connector) => !included.has(connector.id),
  );
  return [...members, ...lines];
}

function descendants(widgets: readonly Widget[], parentId: string): Widget[] {
  const byParent = new Map<string, Widget[]>();
  for (const widget of widgets) {
    if (!widget.parentId) continue;
    const list = byParent.get(widget.parentId) ?? [];
    list.push(widget);
    byParent.set(widget.parentId, list);
  }
  const out: Widget[] = [];
  const walk = (id: string) => {
    for (const child of byParent.get(id) ?? []) {
      out.push(child);
      walk(child.id);
    }
  };
  walk(parentId);
  return out;
}

/** One layout per kanban, shared by bounds, painting and connector endpoints. */
export function layoutsFor(
  widgets: readonly Widget[],
  kanbanStates: Record<string, KanbanState>,
): Map<string, KanbanLayout> {
  const map = new Map<string, KanbanLayout>();
  for (const widget of widgets) {
    if (widget.type !== "kanban") continue;
    const state = kanbanStates[widget.id];
    if (!state) continue;
    map.set(
      widget.id,
      layoutKanban(
        widget,
        widgets.filter((candidate) => candidate.parentId === widget.id),
        state,
      ),
    );
  }
  return map;
}

/**
 * The world box the picture must cover.
 *
 * Cards are placed by their kanban matrix, so a card has no usable `x`/`y` of its own;
 * reading the placement keeps a selected card from exporting as a dot at the origin.
 *
 * A connector contributes no box of its own: its stored rectangle is the bounding box
 * captured at creation, stale as soon as an end moves, while the line itself lies
 * between its two ends — and an included line always has both ends in scope (ADR-138).
 * The stored box is the fallback only for a picture that is a line and nothing else.
 */
export function scopeBounds(
  widgets: readonly Widget[],
  layouts: Map<string, KanbanLayout>,
): Rect | null {
  if (!widgets.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let lineX = Infinity;
  let lineY = Infinity;
  let lineRight = -Infinity;
  let lineBottom = -Infinity;
  const pad = 24;
  for (const widget of widgets) {
    const placement = placementOfCard(layouts, widget.id);
    const matrix = layouts.get(widget.id);
    const box = placement
      ? {
          x: placement.x - placement.width / 2,
          y: placement.y - placement.height / 2,
          width: placement.width,
          height: placement.height,
        }
      : rotatedBounds(matrix ? kanbanWidgetForLayout(widget, matrix) : widget);
    const x = box.x;
    const y = box.y;
    const width = box.width;
    const height = box.height;
    if (widget.type === "frame" && widget.layout?.kind === "table") {
      // The grid can be wider or taller than the frame's plate (manual axes, cells
      // that grew around their objects), so the picture must cover the grid too.
      const grid = widget.layout.active === false ? null : layoutTable(widget, widgets);
      if (grid) {
        minX = Math.min(minX, grid.origin.x);
        minY = Math.min(minY, grid.origin.y);
        maxX = Math.max(maxX, grid.origin.x + grid.width);
        maxY = Math.max(maxY, grid.origin.y + grid.height);
      }
    }
    if (widget.type === "connector") {
      lineX = Math.min(lineX, x);
      lineY = Math.min(lineY, y);
      lineRight = Math.max(lineRight, x + width);
      lineBottom = Math.max(lineBottom, y + height);
      continue;
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }
  if (minX === Infinity) {
    if (lineX === Infinity) return null;
    [minX, minY, maxX, maxY] = [lineX, lineY, lineRight, lineBottom];
  }
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(1, maxX - minX + pad * 2),
    height: Math.max(1, maxY - minY + pad * 2),
  };
}

/** The world point a thread pin sits on, or null when the anchor is outside. */
function commentPoint(
  thread: ExportCommentThread,
  byId: Map<string, Widget>,
  layouts: Map<string, KanbanLayout>,
): { x: number; y: number } | null {
  const anchor = thread.anchor;
  return pinWorld(anchor, anchor.kind === "widget" ? byId.get(anchor.widgetId) : undefined, layouts);
}

/** Unresolved threads whose anchor falls inside the exported scope. */
export function commentsInScope(
  comments: readonly ExportCommentThread[],
  scoped: readonly Widget[],
  box: Rect,
  layouts: Map<string, KanbanLayout>,
): ExportCommentThread[] {
  const byId = new Map(scoped.map((widget) => [widget.id, widget]));
  const allById = new Map(scoped.map((widget) => [widget.id, widget]));
  const inScope = (widgetId: string) => {
    if (byId.has(widgetId)) return true;
    // A card selected on its own is in scope; its anchor is the card id.
    return allById.has(widgetId);
  };
  return comments.filter((thread) => {
    if (thread.resolvedAt) return false;
    if (thread.anchor.kind === "widget") return inScope(thread.anchor.widgetId);
    const point = thread.anchor;
    return (
      point.x >= box.x &&
      point.x <= box.x + box.width &&
      point.y >= box.y &&
      point.y <= box.y + box.height
    );
  });
}

function commentLabel(
  thread: ExportCommentThread,
  byId: Map<string, Widget>,
  pointLabel: string,
): string {
  if (thread.anchor.kind === "point") return pointLabel;
  const widget = byId.get(thread.anchor.widgetId);
  return widget?.title || widget?.content || widget?.type || pointLabel;
}

function wrapText(
  text: string,
  maxChars: number,
  maxLines: number,
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && text.length > lines.join(" ").length) {
    lines[maxLines - 1] = `${lines[maxLines - 1]!.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  return lines;
}

function legendHeight(threads: readonly ExportCommentThread[]): number {
  if (!threads.length) return 0;
  return 58 + threads.reduce((sum, thread) => {
    const messages = Math.min(3, thread.comments.length);
    return sum + 26 + messages * 20;
  }, 0);
}

/**
 * Repeat the stand's mark over the finished picture.
 *
 * A watermark that appears once can be cropped away; a tiled one survives a screenshot
 * and still leaves the board readable at a low alpha. It is drawn after the comment
 * legend so the whole exported sheet carries it (`spec/stage.md` §5).
 */
export function paintWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
  theme: PaintTheme,
): void {
  const size = Math.max(24, Math.min(width, height) / 14);
  ctx.save();
  ctx.globalAlpha = 0.16;
  // The sheet is the board's ground, so the mark is the ink of that ground (ADR-273).
  ctx.fillStyle = ink(theme.palette.canvas, "text");
  ctx.font = `600 ${size}px ${theme.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 6);
  const stepX = Math.max(180, ctx.measureText(text).width * 1.8);
  const stepY = Math.max(120, size * 3);
  const radius = Math.hypot(width, height) / 2 + stepX;
  for (let y = -radius; y <= radius; y += stepY) {
    for (let x = -radius; x <= radius; x += stepX) ctx.fillText(text, x, y);
  }
  ctx.restore();
}

/** One painter for full-size exports and server-generated room covers (ADR-285). */
export function paintExportObjects(ctx: CanvasRenderingContext2D,
  input: Pick<
    ExportRenderInput,
    "widgets" | "theme" | "deck" | "frameChrome" | "side" | "image" | "imageUnavailable"
  >,
  scoped: Widget[], layouts: Map<string, KanbanLayout>, byId: Map<string, Widget>, scale: number,
): void {
  const { palette } = input.theme;
  const cardTitles = new Map<string, string>();
  const cards = new Map<string, Widget>();
  for (const widget of input.widgets) {
    if (widget.type === "card") {
      cards.set(widget.id, widget);
      cardTitles.set(widget.id, widget.title ?? widget.content ?? "");
    }
  }
  const resolve = (id: string) => {
    const widget = byId.get(id);
    if (!widget) return undefined;
    const placement = placementOfCard(layouts, id);
    return placement
      ? {
          ...widget,
          x: placement.x,
          y: placement.y,
          width: placement.width,
          height: placement.height,
        }
      : layouts.has(widget.id) ? kanbanWidgetForLayout(widget, layouts.get(widget.id)!) : widget;
  };
  // A card whose kanban is in the scope is painted by the matrix; a card selected on
  // its own has no matrix to paint it, so it is drawn at its placement instead.
  const included = new Set(scoped.map((widget) => widget.id));
  const paintedByMatrix = (widget: Widget) =>
    widget.type === "card" &&
    !!widget.parentId &&
    included.has(widget.parentId) &&
    layouts.has(widget.parentId);

  for (const painted of paintOrder(scoped)) {
    if (paintedByMatrix(painted)) continue;
    const base = resolve(painted.id) ?? painted;
    const widget = input.deck ? resolveDeckStyle(base, input.deck) : base;
    drawWidget(ctx, widget, scale, {
      selectedIds: [],
      resolve,
      theme: input.theme,
      deck: input.deck,
      frameChrome: input.frameChrome,
      side: input.side?.(widget) ?? null,
      image: input.image,
      imageUnavailable: input.imageUnavailable,
    });
    if (widget.type === "frame" && widget.layout?.kind === "table") {
      drawTable(ctx, widget, scoped, scale, palette, input.theme.fontFamily, input.deck);
    }
    const layout = layouts.get(painted.id);
    if (layout) {
      drawKanban(ctx, layout, scale, cardTitles, {
        selectedIds: [],
        placeholder: input.theme.cardPlaceholder,
        palette,
        fontFamily: input.theme.fontFamily,
        cards,
        cardStatus: input.theme.cardStatus,
        tags: input.theme.tags,
        assigneeColor: input.theme.assigneeColor,
        ground: kanbanGroundOf(widget, palette),
      });
    }
  }
}

const MAX_PIXELS = 16_000_000;

/**
 * Paint the scope on a fresh canvas.
 *
 * A huge board is capped by total pixels rather than by refusing the export: the
 * person gets a smaller but complete picture, not a failed job with no explanation.
 */
export function renderScope(input: ExportRenderInput): ExportRenderResult | null {
  const scoped = scopeWidgets(input.widgets, input.selectedIds, input.scope);
  if (!scoped.length) return null;

  const layouts = layoutsFor(input.widgets, input.kanbanStates);
  const box = input.scopeBox ?? scopeBounds(scoped, layouts);
  if (!box || box.width <= 0 || box.height <= 0) return null;

  let scale = Math.max(0.5, input.scale ?? 2);
  while (box.width * scale * box.height * scale > MAX_PIXELS && scale > 0.5) {
    scale *= 0.8;
  }

  const byId = new Map(input.widgets.map((widget) => [widget.id, widget]));
  const threads = input.includeComments
    ? commentsInScope(input.comments ?? [], scoped, box, layouts)
    : [];
  const width = Math.max(1, Math.ceil(box.width * scale));
  const boardHeight = Math.max(1, Math.ceil(box.height * scale));
  const extra = legendHeight(threads);
  const height = boardHeight + extra;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const { palette } = input.theme;
  const background = input.background ?? "canvas";
  if (background !== "transparent") {
    ctx.fillStyle = background === "deck-paper"
      ? (input.deck?.paper ?? palette.paper)
      : palette.canvas;
    ctx.fillRect(0, 0, width, boardHeight);
  }
  if (extra) {
    ctx.fillStyle = palette.panel;
    ctx.fillRect(0, boardHeight, width, extra);
    ctx.strokeStyle = ink(palette.panel, "line");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, boardHeight + 0.5);
    ctx.lineTo(width, boardHeight + 0.5);
    ctx.stroke();
  }
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-box.x, -box.y);

  paintExportObjects(ctx, input, scoped, layouts, byId, scale);

  // Numbered pins are part of the picture, but not of the board: they use the same
  // points as the rows in the legend below.
  const pointLabel = input.commentPointLabel ?? "Point";
  threads.forEach((thread, index) => {
    const point = commentPoint(thread, byId, layouts);
    if (!point) return;
    const radius = 13 / scale;
    // A pin is the author's colour, with the number as the legend's link (ADR-267).
    ctx.fillStyle = colorForAccount(thread.createdBy ?? null);
    ctx.strokeStyle = palette.objectInk;
    ctx.lineWidth = 1.5 / scale;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = palette.textOnPresence;
    ctx.font = `600 ${11 / scale}px ${input.theme.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(index + 1), point.x, point.y + 0.5 / scale);
  });
  ctx.restore();

  if (extra) {
    const pad = 20;
    let y = boardHeight + 30;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = ink(palette.panel, "text");
    ctx.font = `600 14px ${input.theme.fontFamily}`;
    ctx.fillText(
      `${input.commentsTitle ?? "Comments"} (${threads.length})`,
      pad,
      y,
    );
    y += 24;
    const maxChars = Math.max(24, Math.floor((width - pad * 2) / 7.2));
    threads.forEach((thread, index) => {
      ctx.fillStyle = ink(palette.panel, "text");
      ctx.font = `600 12.5px ${input.theme.fontFamily}`;
      ctx.fillText(
        `#${index + 1}  ${commentLabel(thread, byId, pointLabel).slice(0, maxChars)}`,
        pad,
        y,
      );
      y += 18;
      ctx.font = `12px ${input.theme.fontFamily}`;
      ctx.fillStyle = ink(palette.panel, "muted");
      for (const comment of thread.comments.slice(0, 3)) {
        const body = comment.deletedAt ? "—" : comment.body;
        for (const line of wrapText(`${comment.authorName}: ${body}`, maxChars, 2)) {
          ctx.fillText(line, pad + 12, y);
          y += 19;
        }
      }
      y += 6;
    });
  }

  if (input.watermark) paintWatermark(ctx, width, height, input.watermark, input.theme);

  return { canvas, width, height, box, objects: scoped.length };
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("CANVAS_EMPTY"))),
      type,
      quality,
    );
  });
}
