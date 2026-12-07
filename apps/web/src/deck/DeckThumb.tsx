import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_THEME,
  imageFieldsOf,
  imageVariantFallbacks,
  imageVariantFor,
  type PaintTheme,
} from "@remo/canvas";
import type { DeckFormatId } from "@remo/deck";
import { colorForAccount, type BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { canvasPaletteFromTokens } from "../canvasPalette";
import { deckPaintOrDefault } from "../deckPaint";
import { preloadExportImages, renderScope } from "../exportRender";
import { useI18n } from "../i18n";
import { boardImageCache } from "../imageCache";
import { DEFAULT_SETTINGS } from "../settings";
import {
  deckThumbFit,
  deckThumbSize,
  type DeckThumbScene,
} from "./deckThumbGeometry";

/**
 * One sorter thumbnail (ADR-337, BUILD-BRIEF §4 `Deck/Thumb`, §7).
 *
 * The card shows the slide itself, painted by the export painter with deck paper and no
 * frame chrome, then contained in a canvas of the deck's own aspect. It is not a second
 * rendering rule: `renderScope` is the same path as the stage and the PDF, so a theme,
 * a table or a materialised quiz side cannot disagree with the show.
 *
 * The canvas is painted in a `requestAnimationFrame`, not during React's render, and
 * only when the panel's per-slide signature changes. `aria-hidden` and
 * `pointer-events: none` keep the card's name, role and pointer gestures intact.
 */
export interface DeckThumbProps {
  board: BoardDocument;
  widgets: readonly Widget[];
  /** Resolved once for every card by the panel: kanban state, tags and signatures. */
  scene: DeckThumbScene;
  slideId: string;
  format: DeckFormatId;
}

/**
 * The painter theme, matching the deck stage: the deck is a show, so its text scale and
 * copy come from the same defaults the stage uses, not from the editor panel's theme.
 */
function thumbTheme(
  t: ReturnType<typeof useI18n>["t"],
  tags: DeckThumbScene["tags"],
): PaintTheme {
  return {
    ...DEFAULT_THEME,
    fontFamily: DEFAULT_FONT_FAMILY,
    palette: canvasPaletteFromTokens(),
    cardPlaceholder: t("kanban.cardPlaceholder"),
    kanbanTitle: t("canvas.kanbanPlate"),
    timerExpired: t("facilitation.timer.timeUp"),
    stickerBackLabel: t("sticky.backSide"),
    imageUnavailable: t("canvas.imageUnavailable"),
    cardStatus: {
      todo: t("card.status.todo"),
      in_progress: t("card.status.in_progress"),
      done: t("card.status.done"),
    },
    tags: new Map(Object.values(tags).map((tag) => [tag.id, tag])),
    assigneeColor: colorForAccount,
  };
}

function DeckThumbView({ board, widgets, scene, slideId, format }: DeckThumbProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const [imageTick, setImageTick] = useState(0);
  const size = deckThumbSize(format);
  const signature = scene.signatures.get(slideId) ?? "";
  const slide = useMemo(
    () => widgets.find((widget) => widget.id === slideId),
    [widgets, slideId],
  );

  // The tag record keeps its identity while unchanged (see `deckThumbScene`), so this
  // theme is rebuilt only for a language or tag change, not for every keystroke.
  const paintTheme = useMemo(
    () => thumbTheme(t, scene.tags),
    [t, scene.tags],
  );
  // The document is mutable: the painter context must be read after every change. It is
  // cheap (meta plus the deck order), and the signature already carries the theme id.
  const deck = deckPaintOrDefault(board);

  // A picture decoded after the first paint is a reason to draw again. Unrelated cache
  // entries repaint the card too, but an image arrival is rare next to a text edit.
  useEffect(
    () => boardImageCache.subscribe(() => setImageTick((value) => value + 1)),
    [],
  );

  const scale = Math.min(
    2,
    Math.max(0.5, (size.width * 2) / Math.max(1, slide?.width ?? size.width)),
  );

  // The board may never have painted an off-screen slide's picture. Load its image once
  // per snapshot; the cache event above repaints the thumb when the bitmap arrives.
  useEffect(() => {
    void preloadExportImages(
      {
        widgets: [...widgets],
        selectedIds: [slideId],
        scope: "selection",
        kanbanStates: scene.kanbanStates,
        scale,
      },
      boardImageCache,
    ).catch(() => undefined);
  }, [scene.kanbanStates, scale, slideId, widgets]);

  const imageVariant = (widget: Widget) =>
    imageVariantFor(widget.width * scale, widget.height * scale, 1);
  const image = (widget: Widget): ImageBitmap | null => {
    const { fileId } = imageFieldsOf(widget);
    if (!fileId) return null;
    for (const variant of imageVariantFallbacks(imageVariant(widget))) {
      const bitmap = boardImageCache.peek(fileId, variant);
      if (bitmap) return bitmap;
    }
    return null;
  };
  const imageUnavailable = (widget: Widget): boolean => {
    if (widget.type !== "image") return false;
    const { fileId } = imageFieldsOf(widget);
    if (!fileId) return true;
    return boardImageCache.status(fileId, imageVariant(widget)) === "error";
  };

  // A function ref, not an effect dependency: the effect below schedules one frame per
  // signature change, while the closure always draws the current props.
  drawRef.current = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // Square corners: the CSS wrapper owns the radius and clips the picture.
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.fillStyle = deck.paper;
    ctx.fillRect(0, 0, size.width, size.height);

    const picture = renderScope({
      widgets: [...widgets],
      kanbanStates: scene.kanbanStates,
      selectedIds: [slideId],
      scope: "selection",
      settings: DEFAULT_SETTINGS,
      theme: paintTheme,
      deck,
      frameChrome: false,
      background: "deck-paper",
      scale,
      image,
      imageUnavailable,
    });
    if (!picture) return;

    const fit = deckThumbFit(
      { width: picture.width, height: picture.height },
      format,
    );
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      picture.canvas,
      0,
      0,
      picture.width,
      picture.height,
      fit.x,
      fit.y,
      fit.width,
      fit.height,
    );
  };

  // The effect schedules one frame per repaint trigger; the frame itself reads the
  // latest props through `drawRef`, so the objects in that closure are not dependencies.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature, theme and image tick are the repaint triggers.
  useEffect(() => {
    const frame = requestAnimationFrame(() => drawRef.current());
    return () => cancelAnimationFrame(frame);
  }, [signature, paintTheme, imageTick, format, slideId]);

  return (
    <canvas
      ref={canvasRef}
      className="deck-card-thumb-canvas"
      width={size.width}
      height={size.height}
      aria-hidden="true"
    />
  );
}

export const DeckThumb = memo(DeckThumbView);

export { deckThumbScene } from "./deckThumbGeometry";
export type { DeckThumbScene } from "./deckThumbGeometry";
