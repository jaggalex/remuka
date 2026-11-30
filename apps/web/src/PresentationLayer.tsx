import { FacilitationBody } from "./FacilitationPanel";
import { useEffect, useMemo, useState } from "react";
import {
  addAllFrames,
  addPresentationSlide,
  addPresentationSlides,
  movePresentationSlide,
  removePresentationSlide,
  slideLabel,
  type BoardDocument,
} from "@remo/doc";
import type { BoardConnection, Presence } from "@remo/doc";
import { cellRect, layoutTable, type Camera } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { Button, IconButton, Input } from "@remo/ui";
import { useI18n, type TranslationKey } from "./i18n";
import { HelpLink } from "./help/HelpLink";
import { onQuizStart } from "./quizStart";
import { setQuizCard } from "./quizStore";
import { usePresentation } from "./usePresentation";

/** Kinds that can be a slide: a line between objects is not something to show by itself. */
const SLIDE_KINDS = new Set<Widget["type"]>(["frame", "sticky_note", "text", "card", "kanban", "shape", "image", "stamp", "timer", "group"]);

/** How an object with no name, title or text is called in the slide lists. */
const TYPE_NAMES: Partial<Record<Widget["type"], TranslationKey>> = {
  frame: "tool.frame",
  sticky_note: "tool.sticky",
  text: "tool.text",
  card: "tool.card",
  kanban: "tool.kanban",
  shape: "tool.shape",
  image: "tool.image",
};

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
  camera,
  viewport,
  setCamera,
  connection,
  presence,
  canFacilitate,
  panelOpen,
  onPanelOpen,
  onPresentingChange,
}: {
  board: BoardDocument;
  widgets: Widget[];
  selectedIds: readonly string[];
  camera: Camera;
  viewport: { width: number; height: number };
  setCamera: (camera: Camera) => void;
  connection: BoardConnection | null;
  presence: Presence[];
  canFacilitate: boolean;
  panelOpen: boolean;
  onPanelOpen: (value: boolean) => void;
  /** Tells the canvas to hide state marks that are not content (ADR-193). */
  onPresentingChange: (presenting: boolean) => void;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState("");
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

  useEffect(() => {
    onPresentingChange(Boolean(presentation.local || presentation.remote));
  }, [onPresentingChange, presentation.local, presentation.remote]);

  // The section bar asks for a quiz; the presenter starts it (ADR-326 §5).
  const { startQuiz } = presentation;
  useEffect(() => onQuizStart((frameId) => startQuiz(frameId)), [startQuiz]);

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
  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);
  // People read names, never ids: an object with no name, title or text is named by its
  // kind. Names are not unique (ADR-165), so a repeated one gets its order on the canvas.
  const nameOf = (widget: Widget) => {
    const label = slideLabel(widget);
    if (label !== widget.id) return label;
    return t("presentation.untitled", { type: t(TYPE_NAMES[widget.type] ?? "presentation.object") });
  };
  const labelOf = (id: string) => {
    const widget = byId.get(id);
    return widget ? nameOf(widget) : t("presentation.missing");
  };
  const repeats = { seen: new Map<string, number>(), order: new Map<string, number>() };
  for (const widget of [...widgets].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const name = nameOf(widget);
    const count = (repeats.seen.get(name) ?? 0) + 1;
    repeats.seen.set(name, count);
    repeats.order.set(widget.id, count);
  }
  const ordinal = (id: string) => {
    const widget = byId.get(id);
    if (!widget || (repeats.seen.get(nameOf(widget)) ?? 0) < 2) return null;
    return <span className="presentation-id">· {repeats.order.get(id)}</span>;
  };

  const focusStep =
    presentation.localStep ?? (presentation.watching ? presentation.remoteStep : null);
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

  const chosen = new Set(slides);
  const needle = filter.trim().toLowerCase();
  const available = widgets
    .filter((widget) => !chosen.has(widget.id) && SLIDE_KINDS.has(widget.type))
    .filter((widget) => !needle || nameOf(widget).toLowerCase().includes(needle))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const selectedOnBoard = selectedIds.filter((id) => byId.has(id) && !chosen.has(id));

  return (
    <>
      {focusRect && (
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
      {presentation.local && (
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
          </span>
          <button
            type="button"
            onClick={presentation.previous}
            aria-label={quiz ? t("quiz.previous") : t("presentation.previous")}
          >
            ‹
          </button>
          {quiz && (
            <Button variant="primary" size="compact" onClick={presentation.advance}>
              {quiz.reveal ? t("quiz.next") : t("quiz.reveal")}
            </Button>
          )}
          <button
            type="button"
            onClick={presentation.next}
            aria-label={quiz ? t("quiz.next") : t("presentation.next")}
          >
            ›
          </button>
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

      {presentation.remote && presentation.watching && (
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

      {presentation.notice && <div className="canvas-notice">{presentation.notice}</div>}

      {presentation.panelOpen && (
        <FacilitationBody
          title={t("presentation.title")}
          description={t("presentation.hint")}
          help={<HelpLink topicId="presentation.mode" />}
        >
          <div className="presentation-panel">
            {slides.length === 0 && <p className="muted">{t("presentation.noSlides")}</p>}
            <ol className="presentation-list">
              {slides.map((id, index) => (
                <li key={id}>
                  <span title={labelOf(id)}>
                    {index + 1}. {labelOf(id)} {ordinal(id)}
                  </span>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => movePresentationSlide(board, id, index - 1)}
                    aria-label={t("presentation.up")}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={index === slides.length - 1}
                    onClick={() => movePresentationSlide(board, id, index + 1)}
                    aria-label={t("presentation.down")}
                  >
                    ↓
                  </button>
                  <IconButton icon="close" size="compact" label={t("presentation.remove")} onClick={() => removePresentationSlide(board, id)} />
                </li>
              ))}
            </ol>

            <div className="presentation-picker">
              <Input
                type="search"
                size="compact"
                label={t("presentation.filter")}
                placeholder={t("presentation.filterPlaceholder")}
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
              <ul className="presentation-available">
                {available.map((widget) => (
                  <li key={widget.id}>
                    <span title={nameOf(widget)}>
                      {nameOf(widget)} {ordinal(widget.id)}
                    </span>
                    <Button
                      size="compact"
                      variant="secondary"
                      onClick={() => addPresentationSlide(board, widget.id)}
                    >
                      {t("presentation.add")}
                    </Button>
                  </li>
                ))}
              </ul>
              {available.length === 0 && widgets.length > 0 && (
                <p className="muted">{t("presentation.noAvailable")}</p>
              )}
            </div>

            <div className="presentation-actions">
              <Button variant="secondary" onClick={() => addAllFrames(board)}>
                {t("presentation.addAll")}
              </Button>
              <Button
                variant="secondary"
                disabled={selectedOnBoard.length === 0}
                onClick={() => addPresentationSlides(board, selectedOnBoard)}
              >
                {t("presentation.addSelection", { count: selectedOnBoard.length })}
              </Button>
              <Button
                variant="primary"
                disabled={!canFacilitate || slides.length === 0}
                onClick={presentation.start}
              >
                {t("presentation.start")}
              </Button>
            </div>
            {!canFacilitate && <p className="muted">{t("presentation.forbidden")}</p>}
          </div>
        </FacilitationBody>
      )}
    </>
  );
}
