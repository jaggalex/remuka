import {
  cellRect,
  columnHeaderRect,
  DEFAULT_FONT_FAMILY,
  DEFAULT_THEME,
  type DeckPaint,
  type KanbanLayout,
  layoutTable,
  type PaintTheme,
  roundRect,
  rowHeaderRect,
} from "@remo/canvas";
import { DECK_THEME_BY_ID, type DeckFormatId } from "@remo/deck";
import {
  type BoardDocument,
  colorForAccount,
  type Presence,
  type PresentationStep,
  presentationSlides,
  presentationSteps,
  slideLabel,
} from "@remo/doc";
import { type Rect, rotatedBounds, type StickySide, type Widget } from "@remo/model";
import { IconButton } from "@remo/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { placedWidget } from "../canvasGeometry";
import { canvasPaletteFromTokens } from "../canvasPalette";
import {
  type ExportImageLookup,
  layoutsFor,
  preloadExportImages,
  renderScope,
} from "../exportRender";
import { useI18n } from "../i18n";
import { boardImageCache } from "../imageCache";
import { SAFARI_GESTURES } from "../safariPinch";
import { DEFAULT_SETTINGS } from "../settings";
import { DeckPresenterBar } from "./DeckPresenterBar";
import { SLIDE_TYPE_NAMES, slideDisplayName } from "./deckState";
import { closeDeckNotes, onDeckNotesNavigate, openDeckNotes, updateDeckNotes } from "./notesWindow";
import { StageCursor } from "./StageCursor";
import {
  aspectBox,
  containRect,
  type StageGeometry,
  stageAudienceCursor,
  stageGeometry,
  stageRect,
  tableCropBox,
} from "./stageGeometry";
import { useStageCursor } from "./useStageCursor";

/**
 * The clean deck stage (ADR-337, BUILD-BRIEF §12).
 *
 * The stage replaces the board instead of painting a second canvas on top of it: the
 * current step is rendered by the export painter into an offscreen bitmap, then that
 * bitmap is fitted into the deck card on one full-viewport canvas. Nothing of the
 * board's chrome — grid, selection, frame plate and name, lock badges, comments,
 * reactions or other cursors — is on the path, because the board is never painted.
 *
 * One step can be a whole frame, a table cell with its headers, a sticky/card/text, or
 * one quiz card. The card is always the deck format's rectangle; a table crop is the
 * cell and its headers magnified inside it, and a floating object gets deck paper.
 */
export interface DeckStageProps {
  board: BoardDocument;
  widgets: Widget[];
  /** The current step's object: the frame, the cell's frame, or the quiz card. */
  slide: Widget;
  step: PresentationStep;
  mode: "presenter" | "audience";
  /** The remote peer whose cursor the audience sees (ADR-337 §12). */
  presentingPeer: Presence | null;
  deck?: DeckPaint;
  format: DeckFormatId;
  slideNumber: number;
  slideTotal: number;
  quiz: { index: number; total: number; reveal: boolean } | null;
  atEnd: boolean;
  startedAt: number;
  notes: string;
  nextTitle: string;
  roomName: string;
  onPrevious: () => void;
  onNext: () => void;
  onReveal: () => void;
  onExit: () => void;
  /** The popup was blocked: open the existing Properties/deck surface instead. */
  onNotesFallback?: (slideId: string) => void;
  /** Publishes the presenter's pointer in the step's world coordinates. */
  onCursor?: (cursor: { x: number; y: number } | null) => void;
}

interface StagePlan {
  scope: "frame" | "selection";
  ids: string[];
  /** The world box the offscreen picture covers. */
  box: Rect;
  /** Where that picture lands on the stage. */
  dest: Rect;
  /** The focused table cell, in world coordinates, or null. */
  focus: Rect | null;
  /** A quiz card's shown side; null for every other slide. */
  side: StickySide | null;
}

/** The window is the stage's viewport, including full screen (brief §12.1). */
function useStageViewport(): { width: number; height: number } {
  const read = useCallback(
    () => ({ width: window.innerWidth, height: window.innerHeight }),
    [],
  );
  const [size, setSize] = useState(read);
  useEffect(() => {
    const sync = () => setSize(read());
    window.addEventListener("resize", sync);
    document.addEventListener("fullscreenchange", sync);
    return () => {
      window.removeEventListener("resize", sync);
      document.removeEventListener("fullscreenchange", sync);
    };
  }, [read]);
  return size;
}

/** The deck theme, or the paper theme when the room has not chosen one yet. */
function paintForDeck(board: BoardDocument, deck?: DeckPaint): DeckPaint {
  if (deck) return deck;
  const paper = DECK_THEME_BY_ID.paper;
  return {
    paper: paper.paper,
    surface: paper.surface,
    accent: paper.accent,
    slideIds: new Set(presentationSlides(board)),
  };
}

/** The world box a step paints and where its picture lands on the stage. */
function planStage(
  cardId: string | undefined,
  cellRow: string | undefined,
  cellColumn: string | undefined,
  slide: Widget,
  widgets: Widget[],
  layouts: Map<string, KanbanLayout>,
  geometry: StageGeometry,
  reveal: boolean,
): StagePlan {
  const safe = stageRect(geometry);
  const aspect = safe.width / Math.max(1, safe.height);
  if (cardId) {
    const bounds = rotatedBounds(placedWidget(slide, layouts));
    return {
      scope: "selection",
      ids: [slide.id],
      box: aspectBox(bounds, aspect, Math.max(24, Math.min(bounds.width, bounds.height) * 0.12)),
      dest: safe,
      focus: null,
      side: reveal ? "back" : "front",
    };
  }
  if (slide.type === "frame") {
    const frameBox = rotatedBounds(slide);
    if (cellRow && cellColumn && slide.layout?.kind === "table" && slide.layout.active !== false) {
      const grid = layoutTable(slide, widgets);
      const cell = grid ? cellRect(grid, cellRow, cellColumn) : null;
      if (grid && cell) {
        const column = columnHeaderRect(grid, cellColumn);
        const row = rowHeaderRect(grid, cellRow);
        return {
          scope: "frame",
          ids: [slide.id],
          box: tableCropBox(cell, column, row, aspect, 60),
          dest: safe,
          focus: cell,
          side: null,
        };
      }
    }
    return {
      scope: "frame",
      ids: [slide.id],
      box: frameBox,
      dest: containRect(frameBox, safe),
      focus: null,
      side: null,
    };
  }
  const bounds = rotatedBounds(placedWidget(slide, layouts));
  return {
    scope: "selection",
    ids: [slide.id],
    box: aspectBox(bounds, aspect, Math.max(24, Math.min(bounds.width, bounds.height) * 0.12)),
    dest: safe,
    focus: null,
    side: null,
  };
}

export function DeckStage({
  board,
  widgets,
  slide,
  step,
  mode,
  presentingPeer,
  deck,
  format,
  slideNumber,
  slideTotal,
  quiz,
  atEnd,
  startedAt,
  notes,
  nextTitle,
  roomName,
  onPrevious,
  onNext,
  onReveal,
  onExit,
  onNotesFallback,
  onCursor,
}: DeckStageProps) {
  const { t, lang } = useI18n();
  const { width: viewportWidth, height: viewportHeight } = useStageViewport();
  const geometry = useMemo(
    () => stageGeometry({ width: viewportWidth, height: viewportHeight }, format),
    [viewportWidth, viewportHeight, format],
  );
  const snapshot = board.snapshot();
  const layouts = useMemo(
    () => layoutsFor(widgets, snapshot.kanbanStates),
    [snapshot.kanbanStates, widgets],
  );
  const paint = useMemo(() => paintForDeck(board, deck), [board, deck]);
  const paintTheme = useMemo<PaintTheme>(
    () => ({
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
      tags: new Map(Object.values(snapshot.tags).map((tag) => [tag.id, tag])),
      assigneeColor: colorForAccount,
    }),
    [snapshot.tags, t],
  );

  const cellRow = step.cell?.rowId;
  const cellColumn = step.cell?.columnId;
  const plan = useMemo(
    () =>
      planStage(
        step.cardId,
        cellRow,
        cellColumn,
        slide,
        widgets,
        layouts,
        geometry,
        Boolean(quiz?.reveal),
      ),
    [cellColumn, cellRow, geometry, layouts, quiz?.reveal, slide, step.cardId, widgets],
  );
  // The presenter publishes the pointer; the audience paints the peer's point through
  // the same step box, so a screen size never changes which part of the slide it marks.
  const { onPointerMove, onPointerLeave } = useStageCursor({
    active: mode === "presenter",
    box: plan.box,
    dest: plan.dest,
    onCursor,
  });
  const audienceCursor = stageAudienceCursor(
    mode,
    presentingPeer?.cursor ?? null,
    plan,
  );

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = Math.min(
    6,
    Math.max(0.5, (plan.dest.width * dpr) / Math.max(1, plan.box.width)),
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const barWrapRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef("");
  const enteredFullscreen = useRef(false);
  /** When the browser last left full screen, so its Esc is not the show's Esc too. */
  const fullscreenExitAt = useRef(0);
  const [lookup, setLookup] = useState<ExportImageLookup | null>(null);
  const [thumb, setThumb] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [idle, setIdle] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const label = slideLabel(slide);
  const slideTitle =
    slideDisplayName(slide, widgets, lang) ??
    (label !== slide.id
      ? label
      : t("presentation.untitled", {
          type: t(SLIDE_TYPE_NAMES[slide.type] ?? "presentation.object"),
        }));

  // A table line names the cell and its headers; the K is the cell's place in this
  // section's cell sequence, not the deck's step number (brief §12.3).
  const stepLabel = useMemo(() => {
    if (!cellRow || !cellColumn || slide.type !== "frame" || slide.layout?.kind !== "table") {
      return "";
    }
    if (slide.layout.active === false) return "";
    const grid = layoutTable(slide, widgets);
    if (!grid) return "";
    const column = slide.layout.columns.find((entry) => entry.id === cellColumn);
    const row = slide.layout.rows.find((entry) => entry.id === cellRow);
    const cells = presentationSteps(board).filter(
      (entry) => entry.frameId === slide.id && entry.cell,
    );
    const at = cells.findIndex(
      (entry) => entry.cell?.rowId === cellRow && entry.cell?.columnId === cellColumn,
    );
    return t("deck.stage.cell", {
      column: column?.title || t("section.axis.untitled"),
      row: row?.title || t("section.axis.untitled"),
      current: at < 0 ? 1 : at + 1,
      total: Math.max(1, cells.length),
    });
  }, [board, cellColumn, cellRow, slide, t, widgets]);

  // Pictures are decoded once per step, at the same variant the stage paints. A slow or
  // missing file shows the painter's placeholder and the show goes on.
  useEffect(() => {
    let alive = true;
    setLookup(null);
    void preloadExportImages(
      {
        widgets,
        selectedIds: plan.ids,
        scope: plan.scope,
        kanbanStates: snapshot.kanbanStates,
        scale,
      },
      boardImageCache,
      4_000,
    ).then((decoded) => {
      if (alive) setLookup(decoded);
    });
    return () => {
      alive = false;
    };
  }, [plan, scale, snapshot.kanbanStates, widgets]);

  // A decoded picture arriving later is a reason to repaint the stage. The lookup's
  // functions read the cache at call time, so only a fresh object is needed.
  useEffect(
    () => boardImageCache.subscribe(() => setLookup((current) => (current ? { ...current } : current))),
    [],
  );

  // Paint the current step into the card. The board is not on this path at all.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.max(1, viewportWidth);
    const height = Math.max(1, viewportHeight);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const picture = renderScope({
      widgets,
      kanbanStates: snapshot.kanbanStates,
      selectedIds: plan.ids,
      scope: plan.scope,
      settings: DEFAULT_SETTINGS,
      theme: paintTheme,
      deck: paint,
      frameChrome: false,
      background: "deck-paper",
      scopeBox: plan.box,
      side: plan.side ? () => plan.side : undefined,
      scale,
      image: lookup?.image,
      imageUnavailable: lookup?.unavailable,
    });
    if (!picture) return;

    const safe = stageRect(geometry);
    ctx.save();
    ctx.beginPath();
    roundRect(ctx, safe.x, safe.y, safe.width, safe.height, geometry.radius);
    ctx.clip();
    ctx.fillStyle = paint.paper;
    ctx.fillRect(safe.x, safe.y, safe.width, safe.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      picture.canvas,
      0,
      0,
      picture.width,
      picture.height,
      plan.dest.x,
      plan.dest.y,
      plan.dest.width,
      plan.dest.height,
    );

    // The cell a table step is speaking about: one accent ring with a soft halo, on the
    // slide itself, never a second DOM layer that could drift from the picture.
    if (plan.focus) {
      const focus = focusOnStage(plan);
      if (focus) {
        ctx.strokeStyle = paint.accent;
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = 10;
        roundRect(ctx, focus.x, focus.y, focus.width, focus.height, 12);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }
    ctx.restore();

    // The notes window gets the picture it would otherwise have to render again.
    try {
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = 320;
      thumbCanvas.height = 180;
      const thumbCtx = thumbCanvas.getContext("2d");
      if (thumbCtx) {
        thumbCtx.fillStyle = paint.paper;
        thumbCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
        const fit = containRect(
          { width: picture.width, height: picture.height },
          { x: 0, y: 0, width: thumbCanvas.width, height: thumbCanvas.height },
        );
        thumbCtx.drawImage(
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
        const data = thumbCanvas.toDataURL("image/jpeg", 0.82);
        if (data !== thumbRef.current) {
          thumbRef.current = data;
          setThumb(data);
        }
      }
    } catch {
      // A tainted canvas or a closed document only costs the optional thumbnail.
    }
  }, [
    dpr,
    geometry,
    lookup,
    paint,
    paintTheme,
    plan,
    scale,
    snapshot.kanbanStates,
    viewportHeight,
    viewportWidth,
    widgets,
  ]);

  // The wheel is native and non-passive: a trackpad pan or pinch must neither move the board
  // under the stage nor zoom the page, and React's passive wheel listener cannot say so.
  // Safari reports the pinch with its own events (ADR-360).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const refuse = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const types = ["wheel", ...SAFARI_GESTURES];
    for (const type of types) stage.addEventListener(type, refuse, { passive: false });
    return () => {
      for (const type of types) stage.removeEventListener(type, refuse);
    };
  }, []);

  // Focus stays on the stage: Tab must not walk into the board controls that are
  // hidden under it. The bar's controls are the only stops (brief §14).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const stage = stageRef.current;
      if (event.key !== "Tab" || !stage) return;
      const focusables = Array.from(
        stage.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (!focusables.length) {
        event.preventDefault();
        stage.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const current = document.activeElement;
      const inside = current instanceof HTMLElement && focusables.includes(current);
      if (!inside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Escape leaves full screen first; the next Escape ends the show (brief §12.3).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.fullscreenElement) return;
      // Some browsers report the key twice: once for the full-screen exit and once
      // after it. The first Esc belongs to the browser, the next one to the show.
      if (Date.now() - fullscreenExitAt.current < 350) return;
      event.preventDefault();
      event.stopPropagation();
      onExit();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onExit]);

  // Full screen is the browser's, not the app's: no automatic request, and the stage
  // gives it back when the show ends or the stage unmounts.
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        if (typeof document.exitFullscreen === "function") await document.exitFullscreen();
      } else if (typeof document.documentElement.requestFullscreen === "function") {
        await document.documentElement.requestFullscreen();
        enteredFullscreen.current = true;
      }
    } catch {
      // The browser refused or the document is not active; the show continues.
    }
  }, []);

  useEffect(() => {
    let wasFullscreen = Boolean(document.fullscreenElement);
    const sync = () => {
      const active = Boolean(document.fullscreenElement);
      if (wasFullscreen && !active) fullscreenExitAt.current = Date.now();
      wasFullscreen = active;
      setFullscreen(active);
    };
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      if (
        enteredFullscreen.current &&
        document.fullscreenElement &&
        typeof document.exitFullscreen === "function"
      ) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  // The presenter bar appears on movement or a key and rests after three seconds; a
  // focused control keeps it up, so a keyboard presenter never loses the buttons.
  useEffect(() => {
    if (mode !== "presenter") return;
    let timer: number | undefined;
    const show = () => {
      setIdle(false);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (barWrapRef.current?.contains(document.activeElement)) show();
        else setIdle(true);
      }, 3_000);
    };
    show();
    window.addEventListener("pointermove", show);
    window.addEventListener("pointerdown", show);
    window.addEventListener("keydown", show);
    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("pointermove", show);
      window.removeEventListener("pointerdown", show);
      window.removeEventListener("keydown", show);
    };
  }, [mode]);

  // Focus enters the stage, not the board under it: Tab then walks the presenter bar.
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);

  const payload = useMemo(
    () => ({
      room: roomName,
      lang,
      title: slideTitle,
      index: Math.max(0, slideNumber - 1),
      total: Math.max(1, slideTotal),
      notes,
      ...(nextTitle ? { nextTitle } : {}),
      startedAt,
      ...(thumb ? { thumb } : {}),
    }),
    [lang, nextTitle, notes, roomName, slideNumber, slideTotal, slideTitle, startedAt, thumb],
  );

  useEffect(() => {
    if (!notesOpen) return;
    updateDeckNotes(payload);
  }, [notesOpen, payload]);

  useEffect(() => () => closeDeckNotes(), []);

  useEffect(
    () =>
      onDeckNotesNavigate((direction) => {
        if (direction === 1) onNext();
        else onPrevious();
      }),
    [onNext, onPrevious],
  );

  const openNotes = () => {
    setNotice(null);
    if (openDeckNotes(payload)) {
      setNotesOpen(true);
      return;
    }
    // No new inline window: the existing Properties/deck surface is the fallback.
    setNotesOpen(false);
    setNotice(t("deck.stage.notesBlocked"));
    onNotesFallback?.(slide.id);
  };

  return (
    <div
      ref={stageRef}
      className={`deck-stage is-${mode}`}
      role="region"
      aria-label={t("deck.stage.label")}
      tabIndex={-1}
      data-deck-stage=""
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        // The board's global shortcuts must not edit what the stage hides. The stage
        // keeps its own keys: Tab, Escape and PageUp/PageDown (ADR-337 §14).
        if (
          event.key === "Tab" ||
          event.key === "Escape" ||
          event.key === "PageUp" ||
          event.key === "PageDown"
        ) {
          return;
        }
        event.stopPropagation();
      }}
    >
      <span className="deck-stage-sr" aria-live="polite">
        {quiz
          ? t("quiz.card", { current: quiz.index + 1, total: quiz.total })
          : t("presentation.slide", { current: slideNumber, total: slideTotal })}
      </span>
      <canvas ref={canvasRef} className="deck-stage-canvas" aria-hidden="true" />
      <div
        className="deck-stage-card"
        aria-hidden="true"
        style={{
          left: geometry.left,
          top: geometry.top,
          width: geometry.width,
          height: geometry.height,
          borderRadius: geometry.radius,
        }}
      />
      {audienceCursor && presentingPeer && (
        <StageCursor point={audienceCursor} peer={presentingPeer} />
      )}
      {mode === "presenter" ? (
        <div
          ref={barWrapRef}
          className={`deck-stage-bar-wrap${idle ? " is-idle" : ""}`}
          style={{ bottom: geometry.bar.bottom }}
          onFocusCapture={() => setIdle(false)}
        >
          {atEnd && !quiz && (
            <p className="deck-stage-hint" id="deck-stage-end">
              {t("deck.lastSlide")}
            </p>
          )}
          <DeckPresenterBar
            geometry={geometry}
            slideNumber={slideNumber}
            slideTotal={slideTotal}
            quiz={quiz}
            stepLabel={stepLabel}
            atEnd={atEnd}
            fullscreen={fullscreen}
            idle={idle}
            onPrevious={onPrevious}
            onNext={onNext}
            onReveal={onReveal}
            onNotes={openNotes}
            onToggleFullscreen={() => void toggleFullscreen()}
            onExit={onExit}
          />
        </div>
      ) : (
        // §12.3: the audience's one control is 32×32 at the top-right, visible on hover
        // or keyboard focus. The stage covers the viewport, so a hover on the stage
        // itself would always be true; the reveal hotspot is the control's own corner.
        <div className="deck-stage-audience-exit">
          <span className="deck-stage-audience-exit-hint" aria-hidden="true">
            {t("deck.stage.exitEsc")}
          </span>
          <IconButton
            icon="close"
            className="deck-stage-audience-exit-btn"
            label={t("deck.stage.exitEsc")}
            style={{ width: geometry.exitSize, height: geometry.exitSize }}
            onClick={onExit}
          />
        </div>
      )}
      {notice && (
        <div className="deck-stage-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}

/** The focused cell's rectangle on the card, or null when it falls outside the crop. */
function focusOnStage(plan: StagePlan): Rect | null {
  if (!plan.focus) return null;
  const scaleX = plan.dest.width / Math.max(1, plan.box.width);
  const scaleY = plan.dest.height / Math.max(1, plan.box.height);
  return {
    x: plan.dest.x + (plan.focus.x - plan.box.x) * scaleX,
    y: plan.dest.y + (plan.focus.y - plan.box.y) * scaleY,
    width: plan.focus.width * scaleX,
    height: plan.focus.height * scaleY,
  };
}
