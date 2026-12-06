import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardConnection, Presence } from "@remo/doc";
import { presentationSlides, presentationSteps, quizSteps } from "@remo/doc";
import type { BoardDocument } from "@remo/doc";
import type { PresentationStep } from "@remo/doc";
import {
  cellRect,
  columnHeaderRect,
  layoutTable,
  rowHeaderRect,
  type Camera,
} from "@remo/canvas";
import type { Widget } from "@remo/model";
import type { TranslationKey } from "./i18n";
import { movedStepIndex } from "./presentationNavigation";

/**
 * The camera box of a slide (ADR-165).
 *
 * A connector has no meaningful rectangle of its own: its box is derived from the two
 * objects it joins, so presenting a line shows both ends. Every other object uses its
 * own rectangle.
 */
function slideBox(
  slide: Widget,
  byId: Map<string, Widget>,
): { x: number; y: number; width: number; height: number } {
  const own = {
    x: slide.x,
    y: slide.y,
    width: Math.max(slide.width, 1),
    height: Math.max(slide.height, 1),
  };
  if (slide.type !== "connector") return own;
  const ends = [slide.start?.item, slide.end?.item]
    .map((id) => (id ? byId.get(id) : undefined))
    .filter((widget): widget is Widget => Boolean(widget));
  if (!ends.length) return own;
  const boxes = [own, ...ends.map((widget) => ({
    x: widget.x,
    y: widget.y,
    width: Math.max(widget.width, 1),
    height: Math.max(widget.height, 1),
  }))];
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function widgetsById(widgets: Widget[]): Map<string, Widget> {
  return new Map(widgets.map((widget) => [widget.id, widget]));
}

/** A stable key for one presentation step, used to avoid re-fitting the same step. */
function stepKey(step: Pick<PresentationStep, "frameId" | "cell" | "cardId">): string {
  if (step.cardId) return `card:${step.cardId}`;
  return step.cell
    ? `${step.frameId}:${step.cell.rowId}:${step.cell.columnId}`
    : step.frameId;
}

/** The step described by an awareness payload; old payloads have no cell or card. */
function stepFromState(state: {
  frameId: string;
  cell?: { rowId: string; columnId: string };
  cardId?: string;
}): PresentationStep {
  if (state.cardId) {
    return {
      id: state.cardId,
      slideId: state.frameId,
      frameId: state.frameId,
      cardId: state.cardId,
    };
  }
  return state.cell
    ? {
        id: stepKey({ frameId: state.frameId, cell: state.cell }),
        slideId: state.frameId,
        frameId: state.frameId,
        cell: state.cell,
      }
    : { id: state.frameId, slideId: state.frameId, frameId: state.frameId };
}

/** The frame of a quiz payload, or null for a slide payload. */
function quizFrameOf(state: { frameId: string; cardId?: string } | null): string | null {
  return state?.cardId ? state.frameId : null;
}

/**
 * Presentation is slide order in the document and live state in awareness (ADR-108).
 *
 * The presenter writes `presenting = {frameId, index, startedAt}` to awareness; followers
 * fit the same slide locally instead of mirroring a pixel viewport. Nothing about "who is
 * presenting" is written to the board.
 *
 * A quiz is the same mechanism with two extra fields (ADR-326): `cardId` names the one
 * two-sided sticker this step shows and `reveal` says whether its answer is up. The step
 * source becomes the section's cards, and the painting reads `reveal` as a view override;
 * the board's confirmed side and the audit trail are untouched.
 */
export function usePresentation({
  board,
  widgets,
  camera,
  setCamera,
  connection,
  presence,
  canFacilitate,
  panelOpen,
  setPanelOpen,
  t,
}: {
  board: BoardDocument;
  widgets: Widget[];
  camera: Camera;
  setCamera: (camera: Camera) => void;
  connection: BoardConnection | null;
  presence: Presence[];
  canFacilitate: boolean;
  /** The slide-order panel: its trigger is in the header (spec §10, П1). */
  panelOpen: boolean;
  setPanelOpen: (value: boolean) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}) {
  const [watching, setWatching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const savedCamera = useRef<Camera | null>(null);
  const lastFit = useRef("");

  const self = presence.find((peer) => peer.self);
  const local = self?.presenting ?? null;
  const remotePeer = presence.find((peer) => !peer.self && peer.presenting);
  const remote = remotePeer?.presenting ?? null;
  const slides = presentationSlides(board);

  // A quiz takes its steps from the section it quizzes; a slide presentation keeps the
  // document order (ADR-326 §2). The follower derives the same list from the payload.
  const steps = useMemo<PresentationStep[]>(() => {
    const frameId = quizFrameOf(local) ?? quizFrameOf(remote);
    if (frameId) {
      return quizSteps(board, frameId).map((step) => ({
        id: step.cardId,
        slideId: step.frameId,
        frameId: step.frameId,
        cardId: step.cardId,
      }));
    }
    return presentationSteps(board);
  }, [
    board,
    widgets,
    local?.cardId,
    local?.frameId,
    remote?.cardId,
    remote?.frameId,
  ]);

  const fitStep = useCallback(
    (step: PresentationStep) => {
      // A quiz fits the card itself; a slide fits its frame (or one table cell).
      const slide = widgets.find((widget) => widget.id === (step.cardId ?? step.frameId));
      if (!slide) return;
      let box = slideBox(slide, widgetsById(widgets));
      if (step.cell) {
        const grid =
          slide.layout?.kind === "table" && slide.layout.active !== false
            ? layoutTable(slide, widgets)
            : null;
        const rect = grid ? cellRect(grid, step.cell.rowId, step.cell.columnId) : null;
        const column = grid ? columnHeaderRect(grid, step.cell.columnId) : null;
        const row = grid ? rowHeaderRect(grid, step.cell.rowId) : null;
        const frames = [rect, column, row].filter(
          (entry): entry is NonNullable<typeof entry> => Boolean(entry),
        );
        if (frames.length) {
          // The cell plus its own column and row headers: the audience sees which cell
          // is speaking without the whole table shrinking to a stamp. Padding keeps the
          // focus ring away from the present bar and the screen edge.
          const left = Math.min(...frames.map((entry) => entry.x));
          const top = Math.min(...frames.map((entry) => entry.y));
          const right = Math.max(...frames.map((entry) => entry.x + entry.width));
          const bottom = Math.max(...frames.map((entry) => entry.y + entry.height));
          box = {
            x: left + (right - left) / 2,
            y: top + (bottom - top) / 2,
            width: right - left + 120,
            height: bottom - top + 120,
          };
        }
      }
      const width = Math.max(320, window.innerWidth - 120);
      const height = Math.max(240, window.innerHeight - 180);
      const maxZoom = step.cell ? 1.6 : 2.5;
      const zoom = Math.max(
        0.1,
        Math.min(maxZoom, width / Math.max(box.width, 1), height / Math.max(box.height, 1)),
      );
      setCamera({ x: box.x, y: box.y, zoom });
      lastFit.current = stepKey(step);
    },
    [setCamera, widgets],
  );

  // A follower follows the step, not the presenter's every pan.
  useEffect(() => {
    if (!watching || !remote) return;
    const step = stepFromState(remote);
    if (stepKey(step) === lastFit.current) return;
    fitStep(step);
  }, [
    fitStep,
    remote?.cell?.rowId,
    remote?.cell?.columnId,
    remote?.frameId,
    remote?.cardId,
    watching,
  ]);

  // The presenter stopped: the follower stays where the last slide was.
  useEffect(() => {
    if (!watching || remote) return;
    setWatching(false);
    setNotice(t("presentation.ended"));
  }, [remote, t, watching]);

  /** Refuse a second "now showing" state: the room has one audience (ADR-152). */
  const busyWith = useCallback(
    (): string | null => {
      const other = presence.find((peer) => !peer.self && peer.presenting);
      return other
        ? t("presentation.busy", { name: other.label ?? t("presentation.someone") })
        : null;
    },
    [presence, t],
  );

  const writeStep = useCallback(
    (
      step: PresentationStep,
      index: number,
      startedAt: number,
      reveal = false,
    ) => {
      connection?.awareness?.setLocalStateField("presenting", {
        frameId: step.frameId,
        index,
        ...(step.cell ? { cell: step.cell } : {}),
        ...(step.cardId ? { cardId: step.cardId } : {}),
        ...(step.cardId && reveal ? { reveal: true } : {}),
        startedAt,
      });
    },
    [connection],
  );

  /**
   * Start the show, optionally from one slide's first step.
   *
   * “Present from here” is the same mechanism as the footer's «Показ»: a table slide
   * keeps its first cell. An unknown id falls back to the first step instead of
   * starting nothing.
   */
  const startFrom = useCallback((slideId?: string) => {
    if (!canFacilitate) {
      setNotice(t("presentation.forbidden"));
      return;
    }
    if (!slides.length) {
      setNotice(t("presentation.noSlides"));
      return;
    }
    const busy = busyWith();
    if (busy) {
      setNotice(busy);
      return;
    }
    const found = slideId ? steps.findIndex((step) => step.slideId === slideId) : 0;
    const index = found < 0 ? 0 : found;
    const first = steps[index];
    if (!first) return;
    savedCamera.current = camera;
    writeStep(first, index, Date.now());
    fitStep(first);
    setPanelOpen(false);
    setNotice(null);
  }, [busyWith, camera, canFacilitate, fitStep, slides.length, steps, t, writeStep, setPanelOpen]);

  const start = useCallback(() => startFrom(), [startFrom]);

  /** Start a quiz over one section's two-sided cards (ADR-326 §5). */
  const startQuiz = useCallback(
    (frameId: string) => {
      if (!canFacilitate) {
        setNotice(t("presentation.forbidden"));
        return;
      }
      const cards = quizSteps(board, frameId);
      const first = cards[0];
      if (!first) {
        setNotice(t("quiz.empty"));
        return;
      }
      const busy = busyWith();
      if (busy) {
        setNotice(busy);
        return;
      }
      const step: PresentationStep = {
        id: first.cardId,
        slideId: first.frameId,
        frameId: first.frameId,
        cardId: first.cardId,
      };
      savedCamera.current = camera;
      writeStep(step, 0, Date.now());
      fitStep(step);
      setPanelOpen(false);
      setNotice(null);
    },
    [board, busyWith, camera, canFacilitate, fitStep, setPanelOpen, t, writeStep],
  );

  const stop = useCallback(() => {
    if (!local) return;
    connection?.awareness?.setLocalStateField("presenting", null);
    if (savedCamera.current) setCamera(savedCamera.current);
    savedCamera.current = null;
    setWatching(false);
    setNotice(null);
  }, [connection, local, setCamera]);

  const go = useCallback(
    (direction: 1 | -1) => {
      if (!local || !steps.length) return;
      // A deck show ends on its last step; a quiz keeps its old wraparound (ADR-326).
      // Table cells are steps too, so they still advance inside one slide (ADR-337).
      const index = movedStepIndex(local.index, direction, steps.length, Boolean(local.cardId));
      if (index === null) return;
      const step = steps[index]!;
      // Moving to another card always shows its question, never its answer.
      writeStep(step, index, local.startedAt);
      fitStep(step);
    },
    [fitStep, local, steps, writeStep],
  );

  /** Reveal the active card's answer; a revealed card advances instead (ADR-326 §4). */
  const advance = useCallback(() => {
    if (!local?.cardId) return;
    if (local.reveal) {
      go(1);
      return;
    }
    const step = stepFromState(local);
    writeStep(step, local.index, local.startedAt, true);
  }, [go, local, writeStep]);

  const join = useCallback(() => {
    if (!remote) return;
    setWatching(true);
    const step = stepFromState(remote);
    if (stepKey(step) !== lastFit.current) fitStep(step);
  }, [fitStep, remote]);

  const leave = useCallback(() => setWatching(false), []);
  const returnToPresenter = useCallback(() => {
    if (remote) {
      setWatching(true);
      fitStep(stepFromState(remote));
    }
  }, [fitStep, remote]);

  const shownStep = local
    ? stepFromState(local)
    : watching && remote
      ? stepFromState(remote)
      : null;
  const quizIndex = (() => {
    if (!shownStep?.cardId) return 0;
    const index = steps.findIndex((step) => step.cardId === shownStep.cardId);
    return index < 0 ? 0 : index;
  })();
  const quiz = shownStep?.cardId
    ? {
        frameId: shownStep.frameId,
        cardId: shownStep.cardId,
        index: quizIndex,
        total: steps.length,
        reveal: Boolean((local ?? remote)?.reveal),
        presenter: Boolean(local),
      }
    : null;

  return {
    panelOpen,
    setPanelOpen,
    watching,
    notice,
    setNotice,
    slides,
    steps,
    local,
    remote,
    localStep: local ? stepFromState(local) : null,
    remoteStep: remote ? stepFromState(remote) : null,
    /** The single remote presenter, with its cursor and colour (ADR-337 §12). */
    presentingPeer: remotePeer ?? null,
    presenterName: local ? self?.label : remotePeer?.label,
    start,
    startFrom,
    startQuiz,
    stop,
    next: () => go(1),
    previous: () => go(-1),
    advance,
    quiz,
    join,
    leave,
    returnToPresenter,
  };
}
