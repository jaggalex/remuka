import type { DeckFormatId } from "@remo/deck";
import type { BoardDocument } from "@remo/doc";
import type { KanbanState, Rect, Tag, Widget } from "@remo/model";
import { containRect } from "./stageGeometry";

/**
 * The sorter thumbnail's pure geometry and repaint signature
 * (ADR-337, BUILD-BRIEF §4 `Deck/Thumb`, §7).
 *
 * The thumb is the deck's own aspect: 128 × 72 at 16:9 and 96 × 72 at 4:3. The painter
 * renders the slide into a picture of whatever box the slide actually occupies; this
 * module only says how large the canvas is and where the picture lands in it. Nothing
 * here touches the DOM, so the contain/centre rule and the signature are testable
 * without a browser.
 */
export const DECK_THUMB_WIDTH: Record<DeckFormatId, number> = {
  "16:9": 128,
  "4:3": 96,
};

export const DECK_THUMB_HEIGHT = 72;

export function deckThumbSize(format: DeckFormatId): { width: number; height: number } {
  return { width: DECK_THUMB_WIDTH[format], height: DECK_THUMB_HEIGHT };
}

/** The slide picture contained and centred in the thumb, never stretched or cropped. */
export function deckThumbFit(
  source: { width: number; height: number },
  format: DeckFormatId,
): Rect {
  return containRect(source, { x: 0, y: 0, ...deckThumbSize(format) });
}

const SEPARATOR = "\u0001";

/**
 * The fields that change a slide's picture, in a compact string.
 *
 * Notes are deliberately absent: they are materialised on the widget for the presenter
 * but never painted on the slide. Text formatting contributes its run count; the text
 * itself is already in `title`/`content`/`backContent`. The expensive structures (a
 * style, a table layout, connector geometry) are small and are serialised as they are.
 */
function widgetSignature(widget: Widget): string {
  return [
    widget.id,
    widget.type,
    widget.parentId ?? "",
    widget.x,
    widget.y,
    widget.width,
    widget.height,
    widget.rotation ?? 0,
    widget.z ?? "",
    widget.zTie ?? "",
    widget.groupId ?? "",
    widget.name ?? "",
    widget.title ?? "",
    widget.content ?? "",
    widget.backContent ?? "",
    widget.side ?? "",
    widget.label ?? "",
    widget.shapeKind ?? "",
    widget.status ?? "",
    widget.assigneeName ?? "",
    widget.runs?.length ?? 0,
    widget.lines?.length ?? 0,
    widget.backRuns?.length ?? 0,
    widget.backLines?.length ?? 0,
    widget.fileId ?? "",
    widget.naturalWidth ?? "",
    widget.naturalHeight ?? "",
    widget.dominantColor ?? "",
    widget.routing ?? "",
    widget.arrow ?? "",
    widget.tagIds?.join(",") ?? "",
    widget.style ? JSON.stringify(widget.style) : "",
    widget.layout ? JSON.stringify(widget.layout) : "",
    widget.cell ? JSON.stringify(widget.cell) : "",
    widget.waypoints ? JSON.stringify(widget.waypoints) : "",
    widget.timer ? JSON.stringify(widget.timer) : "",
  ].join(SEPARATOR);
}

/**
 * One signature per slide, so an unrelated edit does not repaint the whole sorter.
 *
 * A slide is its root plus its descendants: a frame's picture is the frame and the
 * objects inside it. Kanban state is board-scoped rather than widget-scoped (a card's
 * place lives in the kanban record), so any kanban change is a reason to repaint; that
 * is rare next to a text edit and keeps the signature honest.
 */
export function deckThumbSignatures(
  widgets: readonly Widget[],
  slides: readonly string[],
  format: DeckFormatId,
  themeId: string,
  kanbanStates: Readonly<Record<string, KanbanState>>,
): Map<string, string> {
  const byId = new Map<string, Widget>();
  const byParent = new Map<string, Widget[]>();
  for (const widget of widgets) {
    byId.set(widget.id, widget);
    if (!widget.parentId) continue;
    const children = byParent.get(widget.parentId) ?? [];
    children.push(widget);
    byParent.set(widget.parentId, children);
  }

  const kanbanKey = JSON.stringify(kanbanStates);
  const signatures = new Map<string, string>();
  for (const slideId of slides) {
    const root = byId.get(slideId);
    if (!root) continue;
    const parts = [format, themeId, kanbanKey];
    const seen = new Set<string>();
    const walk = (widget: Widget) => {
      // A malformed document can name a cycle; a signature must not spin on it.
      if (seen.has(widget.id)) return;
      seen.add(widget.id);
      parts.push(widgetSignature(widget));
      for (const child of byParent.get(widget.id) ?? []) walk(child);
    };
    walk(root);
    signatures.set(slideId, parts.join(SEPARATOR));
  }
  return signatures;
}

/** What one thumbnail needs from the board, resolved once for every card in the panel. */
export interface DeckThumbScene {
  kanbanStates: Record<string, KanbanState>;
  tags: Record<string, Tag>;
  /** slide id → content signature; a card repaints only when its own entry changes. */
  signatures: Map<string, string>;
}

/**
 * Keep the tag record's identity while its content is unchanged.
 *
 * The snapshot builds a fresh object on every edit. The painter theme is memoised on the
 * tags, so without this a keystroke anywhere would make every card build a new theme and
 * repaint. The cache is module-level because the deck vocabulary is one small value and
 * every card in the panel wants the same record.
 */
let tagCache: { key: string; tags: Record<string, Tag> } | null = null;

function stableTags(tags: Record<string, Tag>): Record<string, Tag> {
  const key = JSON.stringify(tags);
  if (tagCache?.key !== key) tagCache = { key, tags };
  return tagCache.tags;
}

/**
 * Read the panel's one immutable scene.
 *
 * `widgets` is the panel's snapshot prop, so this is a cache hit in the common case.
 * The signatures travel with the scene: every card shares the same map instead of
 * walking the document again.
 */
export function deckThumbScene(
  board: BoardDocument,
  widgets: readonly Widget[],
  slides: readonly string[],
  format: DeckFormatId,
  themeId: string,
): DeckThumbScene {
  const snapshot = board.snapshot();
  return {
    kanbanStates: snapshot.kanbanStates,
    tags: stableTags(snapshot.tags),
    signatures: deckThumbSignatures(
      widgets,
      slides,
      format,
      themeId,
      snapshot.kanbanStates,
    ),
  };
}
