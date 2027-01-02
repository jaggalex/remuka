import { useContext, useState } from "react";
import { TourAccess } from "./tours/TourAccess";
import { TourLayer, type PlayingTour } from "./tours/TourLayer";
import type { CameraSource } from "./cameraStore";
import { type Camera, cellRect, layoutTable } from "@remo/canvas";
import type { BoardConnection, BoardDocument, Presence } from "@remo/doc";
import { slideLabel } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button, IconButton } from "@remo/ui";
import { useCallback, useEffect, useMemo } from "react";
import { DeckPanel } from "./deck/DeckPanel";
import { DeckStage } from "./deck/DeckStage";
import { deckFormatOf } from "./deck/deckState";
import { requestDeckNotes } from "./deck/noteRequest";
import { onPresentStart } from "./deck/presentStart";
import { useDeckPaint } from "./deckPaint";
import { useI18n } from "./i18n";
import { slideDisplayName } from "./deck/deckState";
import { onQuizStart } from "./quizStart";
import { setQuizCard } from "./quizStore";
import { usePresentation } from "./usePresentation";

/**
 * Presentation controls (ADR-108, ADR-165).
 *
 * A floating trigger and a compact panel keep the board readable; the presenter's live
 * state lives in awareness, and the order of any objects lives in the document.
 */
export function PresentationLayer({
  board,
  widgets,
  selectedIds,
  onSelect,
  camera,
  viewport,
  setCamera,
  connection,
  presence,
  canFacilitate,
  panelOpen,
  onPanelOpen,
  onPresentingChange,
  onTourVisibility,
  onExport,
}: {
  board: BoardDocument;
  widgets: Widget[];
  selectedIds: readonly string[];
  onSelect: (ids: string[]) => void;
  camera: Camera;
  viewport: { width: number; height: number };
  setCamera: (camera: Camera, source?: CameraSource) => void;
  connection: BoardConnection | null;
  presence: Presence[];
  canFacilitate: boolean;
  panelOpen: boolean;
  onPanelOpen: (value: boolean) => void;
  /** Tells the canvas to hide state marks that are not content (ADR-193). */
  onPresentingChange: (presenting: boolean) => void;
  onTourVisibility: (hidden: ReadonlySet<string> | null) => void;
  /** Opens the export dialog; the deck PDF scope is a separate follow-up. */
  onExport?: () => void;
}) {
  const { t, lang } = useI18n();
  const presentation = usePresentation({
    board,
    widgets,
    camera,
    setCamera,
    connection,
    presence,
    canFacilitate,
    panelOpen,
    setPanelOpen: onPanelOpen,
    t,
  });
  const deck = useDeckPaint(board);
  const access = useContext(TourAccess);
  const [tourOpen, setTourOpen] = useState(false);
  const [playing, play] = useState<PlayingTour | null>(null);
  const allowTours = access?.enabled && !presentation.local && !presentation.watching;
  useEffect(() => {
    if (!access?.enabled) setTourOpen(false);
    if (!allowTours) play(null);
  }, [allowTours, access?.enabled]);

  // The stage publishes its pointer through the same awareness field as the board; the
  // audience reads it back from the presenting peer (ADR-337 §12).
  const onStageCursor = useCallback(
    (cursor: { x: number; y: number } | null) => connection?.setCursor(cursor),
    [connection],
  );

  useEffect(() => {
    onPresentingChange(Boolean(playing || presentation.local || presentation.remote));
  }, [onPresentingChange, playing, presentation.local, presentation.remote]);

  // The section bar asks for a quiz; the presenter starts it (ADR-326 §5).
  const { startQuiz } = presentation;
  useEffect(() => onQuizStart((frameId) => startQuiz(frameId)), [startQuiz]);

  // «Провести → Начать презентацию» asks the same presenter to start from slide 1.
  const { start } = presentation;
  useEffect(() => onPresentStart(start), [start]);

  // The painter reads the shown card from a small store, not from awareness (ADR-326).
  const quiz = presentation.quiz;
  const quizCardId = quiz?.cardId ?? null;
  const quizReveal = quiz?.reveal ?? false;
  useEffect(() => {
    setQuizCard(quizCardId ? { cardId: quizCardId, side: quizReveal ? "back" : "front" } : null);
  }, [quizCardId, quizReveal]);
  useEffect(() => () => setQuizCard(null), []);

  // A running quiz owns Space and the arrows: they must not nudge an object or open a
  // personal peek. Capture on the window stops them before the board's own listener
  // (ADR-326 §4). A focused control keeps its native Space activation.
  const presenterQuiz = quiz?.presenter ?? false;
  const { advance, next: quizNext, previous: quizPrevious, stop: quizStop } = presentation;
  useEffect(() => {
    if (!presenterQuiz) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === " " && target?.closest("button, a[href], summary, [role=button]")) {
        return;
      }
      const forward =
        event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "PageDown";
      const back =
        event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "PageUp";
      if (event.key !== " " && !forward && !back && event.key !== "Escape") return;
      // One Escape leaves full screen, the next ends the show (ADR-337 §12.3).
      if (event.key === "Escape" && document.fullscreenElement) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === " ") advance();
      else if (forward) quizNext();
      else if (back) quizPrevious();
      else quizStop();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [advance, presenterQuiz, quizNext, quizPrevious, quizStop]);

  // PageDown / PageUp page the presenter's steps (ADR-108). The arrow keys keep panning
  // the canvas and nudging objects, so a live edit never turns into a slide change.
  const presentingLocally = Boolean(presentation.local);
  const { next, previous } = presentation;
  useEffect(() => {
    if (!presentingLocally) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "PageDown" && event.key !== "PageUp") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      if (event.key === "PageDown") next();
      else previous();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [presentingLocally, next, previous]);

  const slides = presentation.slides;
  const atDeckEnd =
    Boolean(presentation.local) &&
    !quiz &&
    (presentation.local?.index ?? 0) >= presentation.steps.length - 1;
  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);

  // The deck stage replaces the board while a show runs (ADR-337, brief §12). A stale
  // awareness id or an arbitrary board presentation keeps the old bar: the stage must
  // never make a show that used to work impossible.
  const stageStep =
    presentation.localStep ?? (presentation.watching ? presentation.remoteStep : null);
  const stageSlide = stageStep
    ? byId.get(stageStep.cardId ?? stageStep.frameId)
    : undefined;
  const stageActive = Boolean(
    stageStep &&
      stageSlide &&
      // A connector has no box of its own; the old bar still shows both of its ends.
      stageSlide.type !== "connector" &&
      (slides.length > 0 || stageStep.cardId),
  );
  const stageSlideIndex = stageStep ? slides.indexOf(stageStep.slideId) : -1;
  const nextSlideId = stageSlideIndex >= 0 ? slides[stageSlideIndex + 1] : undefined;
  const nextSlide = nextSlideId ? byId.get(nextSlideId) : undefined;
  const stageNumber = quiz
    ? quiz.index + 1
    : stageSlideIndex >= 0
      ? stageSlideIndex + 1
      : null;
  const stageTotal = quiz ? quiz.total : slides.length;
  const startedAt = (presentation.local ?? presentation.remote)?.startedAt ?? 0;
  const fallbackNotes = (slideId: string) => {
    onSelect([slideId]);
    requestDeckNotes(slideId);
  };

  const focusStep = stageStep;
  const cellLabel = (() => {
    if (!focusStep?.cell) return "";
    const frame = byId.get(focusStep.frameId);
    if (!frame || frame.layout?.kind !== "table") return "";
    const column = frame.layout.columns.find((entry) => entry.id === focusStep.cell!.columnId);
    const row = frame.layout.rows.find((entry) => entry.id === focusStep.cell!.rowId);
    return `${column?.title || t("section.axis.untitled")} × ${
      row?.title || t("section.axis.untitled")
    }`;
  })();
  const focusRect = (() => {
    if (!focusStep?.cell) return null;
    const frame = byId.get(focusStep.frameId);
    if (!frame || frame.layout?.kind !== "table" || frame.layout.active === false) {
      return null;
    }
    const grid = layoutTable(frame, widgets);
    const rect = grid ? cellRect(grid, focusStep.cell.rowId, focusStep.cell.columnId) : null;
    if (!rect) return null;
    return {
      left: (rect.x - camera.x) * camera.zoom + viewport.width / 2,
      top: (rect.y - camera.y) * camera.zoom + viewport.height / 2,
      width: rect.width * camera.zoom,
      height: rect.height * camera.zoom,
    };
  })();

  return (
    <>
      {stageActive && stageStep && stageSlide && (
        <DeckStage
          board={board}
          widgets={widgets}
          slide={stageSlide}
          step={stageStep}
          mode={presentation.local ? "presenter" : "audience"}
          presentingPeer={presentation.presentingPeer}
          deck={deck}
          format={deckFormatOf(board)}
          slideNumber={stageNumber ?? 1}
          slideTotal={Math.max(1, stageTotal)}
          quiz={quiz}
          atEnd={atDeckEnd}
          startedAt={startedAt}
          notes={stageSlide.notes ?? ""}
          nextTitle={nextSlide ? slideDisplayName(nextSlide, widgets, lang) ?? slideLabel(nextSlide) : ""}
          roomName={board.title || t("deck.title")}
          onPrevious={presentation.previous}
          onNext={presentation.next}
          onReveal={presentation.advance}
          onExit={presentation.local ? presentation.stop : presentation.leave}
          onNotesFallback={fallbackNotes}
          onCursor={onStageCursor}
        />
      )}
      {focusRect && !stageActive && (
        <div
          className="present-cell-focus"
          style={{
            left: focusRect.left,
            top: focusRect.top,
            width: focusRect.width,
            height: focusRect.height,
          }}
          aria-hidden="true"
        />
      )}
      {presentation.local && !stageActive && (
        <div className="present-bar" role="status">
          <span>
            {quiz
              ? t("quiz.card", { current: quiz.index + 1, total: quiz.total })
              : t("presentation.slide", {
                  current: (presentation.local.index ?? 0) + 1,
                  total: presentation.steps.length,
                })}
            {quiz?.reveal && (
              <span className="present-cell-label">{t("quiz.answerShown")}</span>
            )}
            {!quiz && cellLabel && <span className="present-cell-label">{cellLabel}</span>}
            {atDeckEnd && (
              <span className="present-cell-label" id="present-last-slide">
                {t("deck.lastSlide")}
              </span>
            )}
          </span>
          <IconButton
            icon="chevron-right"
            className="present-prev"
            label={quiz ? t("quiz.previous") : t("presentation.previous")}
            onClick={presentation.previous}
          />
          {quiz && (
            <Button variant="primary" size="compact" onClick={presentation.advance}>
              {quiz.reveal ? t("quiz.next") : t("quiz.reveal")}
            </Button>
          )}
          <IconButton
            icon="chevron-right"
            className="present-next"
            label={quiz ? t("quiz.next") : t("presentation.next")}
            aria-describedby={atDeckEnd ? "present-last-slide" : undefined}
            disabled={atDeckEnd}
            title={atDeckEnd ? t("deck.lastSlide") : undefined}
            onClick={presentation.next}
          />
          <Button size="compact" onClick={presentation.stop}>
            {t("presentation.stop")}
          </Button>
        </div>
      )}

      {presentation.remote && !presentation.watching && (
        <div className="present-join" role="dialog" aria-label={t("presentation.title")}>
          <span>
            {t("presentation.running", {
              name: presentation.presenterName ?? t("presentation.someone"),
            })}
          </span>
          <Button variant="primary" size="compact" onClick={presentation.join}>
            {t("presentation.watch")}
          </Button>
        </div>
      )}

      {presentation.remote && presentation.watching && !stageActive && (
        <div className="present-follow" role="status">
          <span>
            {t("presentation.watching", {
              name: presentation.presenterName ?? t("presentation.someone"),
            })}
            {quiz ? (
              <span className="present-cell-label">
                {t("quiz.card", { current: quiz.index + 1, total: quiz.total })}
                {quiz.reveal ? ` · ${t("quiz.answerShown")}` : ""}
              </span>
            ) : (
              cellLabel && <span className="present-cell-label">{cellLabel}</span>
            )}
          </span>
          <Button variant="primary" size="compact" onClick={presentation.returnToPresenter}>
            {t("presentation.return")}
          </Button>
          <Button size="compact" onClick={presentation.leave}>
            {t("presentation.leave")}
          </Button>
        </div>
      )}

      {presentation.notice && (
        <div className={stageActive ? "deck-stage-notice" : "canvas-notice"}>
          {presentation.notice}
        </div>
      )}

      {allowTours && <TourLayer onVisibility={onTourVisibility} board={board} widgets={widgets} camera={camera} viewport={viewport}
        setCamera={setCamera} selectedIds={selectedIds} editing={tourOpen} visible={panelOpen}
        closeEditor={() => setTourOpen(false)} playing={playing} play={play} />}
      {presentation.panelOpen && !(tourOpen && allowTours) && !playing && (
        <DeckPanel
          onTours={allowTours && (access.canEdit || access.publisher.manage || access.tours.length) ? () => {
            setTourOpen(true);
            void access.reload().catch(() => {});
          } : undefined}
          board={board}
          widgets={widgets}
          selectedIds={selectedIds}
          slides={slides}
          canFacilitate={canFacilitate}
          presenting={presentation.local ? "local" : presentation.remote ? "remote" : null}
          presenterName={presentation.presenterName ?? null}
          watching={presentation.watching}
          onClose={() => onPanelOpen(false)}
          onSelect={onSelect}
          onStart={presentation.start}
          onStartFrom={presentation.startFrom}
          onWatch={presentation.join}
          onExport={onExport}
        />
      )}
    </>
  );
}
