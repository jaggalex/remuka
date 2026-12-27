import { Button, IconButton } from "@remo/ui";
import type { KanbanLayout } from "@remo/canvas";
import type { NoteDirection } from "@remo/doc";
import type { ConnectorSide, Widget } from "@remo/model";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  anchorSlotDecision,
  freeConnectedCenter,
  sideOfDirection,
  type AnchorSlotDecision,
  type ContinuePreview,
} from "./canvasGeometry";
import { addsToSelection } from "./additivePress";
import { edgeContinueTargets, type EdgeContinueTarget, type Frame } from "./floatingTargets";
import { continueCardAt } from "./continueCard";
import { useCanvasEdges } from "./edges/canvasEdges";
import { handOver } from "./handOver";
import { bodyAt, lineAt, middleOfSmall } from "./hitTolerance";
import { useI18n } from "./i18n";
import type { BoardSettings } from "./settings";
import { areaAt } from "./selection-ui/placement";
import { TOUCH_SLOP } from "./touchPress";
import { useDismiss } from "./useDismiss";
import type { Gestures } from "./useGestures";

const DIRECTIONS: NoteDirection[] = ["left", "right", "up", "down"];

const TIP: Record<
  NoteDirection,
  "continue.tip.left" | "continue.tip.right" | "continue.tip.above" | "continue.tip.below"
> = {
  left: "continue.tip.left",
  right: "continue.tip.right",
  up: "continue.tip.above",
  down: "continue.tip.below",
};

/** The 44 px hit area and the radius of the disc a person sees in it. */
const PLUS = 44;
const DISC = 12;
/** A mouse on its way across a "+" does not open the card, and a short miss does not close it. */
const CARD_DELAY = 200;
/** Panels over the board that the card should leave readable. */
const PANELS = ".tool-rail, .sticky-bar, .sticker-sheet, .canvas-hud";

/**
 * Two quick taps are also a double click, and the browser sends it to whatever the point
 * shows by then: the board has moved to the new object, and bare canvas would get a note.
 */
function dropDoubleClick() {
  const stop = () => {
    window.removeEventListener("dblclick", drop, true);
    window.removeEventListener("pointerdown", stop, true);
  };
  const drop = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    stop();
  };
  window.addEventListener("dblclick", drop, true);
  window.addEventListener("pointerdown", stop, true);
}

/** Width the tip may take, so it can be clamped inside the viewport before it renders. */
const TIP_WIDTH = 260;

const LABEL: Record<NoteDirection, "continue.left" | "continue.right" | "continue.above" | "continue.below"> = {
  left: "continue.left",
  right: "continue.right",
  up: "continue.above",
  down: "continue.below",
};

/**
 * The quiet "+" on the edge of a selected note or shape (ADR-195, ADR-201).
 *
 * It is also the object's port: a click continues, a drag draws a line, so the selected
 * note carries one control per side instead of a "+" and a port circle 30 px apart.
 *
 * This is a real DOM button, not a painted circle: it is reachable with Tab and Enter,
 * it shows the preview on focus, and on touch the first tap arms the preview and the
 * second confirms. The object bar no longer carries the four continue buttons.
 *
 * The hit area is wider than the disc, so it may lie over another object. There the object
 * wins: its whole body for a mouse, the middle of a small one for a finger (ADR-365 §4).
 */
export function EdgeContinueLayer({
  source,
  frame,
  widgets,
  layouts,
  settings,
  readOnly,
  editing,
  busy,
  presenting,
  onPreview,
  onCreate,
  onConnect,
  connectDrag,
}: {
  source: Widget | null;
  frame: Frame;
  widgets: readonly Widget[];
  layouts: Map<string, KanbanLayout>;
  settings: BoardSettings;
  readOnly: boolean;
  editing: boolean;
  busy: boolean;
  presenting: boolean;
  onPreview: (preview: ContinuePreview | null) => void;
  onCreate: (id: string, direction: NoteDirection, center?: { x: number; y: number }) => void;
  onConnect: (
    fromId: string,
    toId: string,
    sides: { startSide: ConnectorSide; endSide: ConnectorSide },
  ) => void;
  /**
   * The "+" is also the port (ADR-201): a drag from it hands over to the canvas line
   * gesture, which then receives the forwarded moves and the release.
   */
  connectDrag?: Pick<Gestures, "resolve" | "startConnect" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState<{ direction: NoteDirection; armed: boolean } | null>(null);
  /** The card follows a mouse with a delay; a finger or a key asked for it (ADR-365 §5). */
  const [cardShown, setCardShown] = useState(false);
  const [cardPlace, setCardPlace] = useState<{ left: number; top: number } | null>(null);
  const [touching, setTouching] = useState(false);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  /** The press that began on the card itself; a click without one was meant for the "+". */
  const cardPressed = useRef(false);
  const armed = useRef(false);
  const pointer = useRef("mouse");
  /** A press on a "+": where it began, and whether it became a line drag. */
  const press = useRef<{ direction: NoteDirection; x: number; y: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);
  /** A finger on a "+": it acts when lifted, so a pinch that starts here creates nothing. */
  const touched = useRef(false);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const eligible =
    Boolean(source) &&
    !readOnly &&
    !editing &&
    !busy &&
    !presenting &&
    (source?.type === "sticky_note" || source?.type === "shape") &&
    !source?.locked;

  const edges = useCanvasEdges();
  const covers = useMemo(
    () => (edges.compact ? edges.covers.map((box) => areaAt(box.x, box.y, box.width, box.height)) : []),
    [edges],
  );
  const targets = useMemo(
    () => (source && eligible ? edgeContinueTargets(source, frame, covers) : []),
    [covers, eligible, frame, source],
  );

  const entries = useMemo(() => {
    const map = new Map<
      NoteDirection,
      { decision: AnchorSlotDecision; freeCenter: { x: number; y: number } }
    >();
    if (!source || !eligible) return map;
    const gap = { ratio: settings.notes.gapRatio, min: settings.notes.minGap };
    for (const direction of DIRECTIONS) {
      const decision = anchorSlotDecision(source, direction, widgets, layouts, gap);
      const free = freeConnectedCenter(source, direction, widgets, layouts, gap);
      map.set(direction, { decision, freeCenter: free.center });
    }
    return map;
  }, [eligible, layouts, settings.notes.gapRatio, settings.notes.minGap, source, widgets]);

  useEffect(() => {
    if (eligible) return;
    window.clearTimeout(timer.current);
    armed.current = false;
    setActive(null);
    onPreview(null);
  }, [eligible, onPreview]);

  const show = (direction: NoteDirection, isArmed: boolean, by: "mouse" | "touch" | "keys") => {
    if (!source) return;
    const entry = entries.get(direction);
    if (!entry) return;
    window.clearTimeout(timer.current);
    if (by !== "mouse") setCardShown(true);
    else if (active?.direction !== direction || !cardShown) {
      setCardShown(false);
      timer.current = window.setTimeout(() => setCardShown(true), CARD_DELAY);
    }
    setTouching(by === "touch");
    setActive({ direction, armed: isArmed });
    onPreview({
      source,
      direction,
      decision: entry.decision,
      freeCenter: entry.freeCenter,
    });
  };

  const hide = () => {
    window.clearTimeout(timer.current);
    armed.current = false;
    setActive(null);
    onPreview(null);
  };

  const execute = (direction: NoteDirection) => {
    if (!source) return;
    const entry = entries.get(direction);
    if (!entry) return;
    const { decision, freeCenter } = entry;
    if (decision.kind === "clone") {
      onCreate(source.id, direction, freeCenter);
    } else if (decision.kind === "connect") {
      onConnect(source.id, decision.target.id, {
        startSide: sideOfDirection(direction),
        endSide: decision.endSide,
      });
    }
    hide();
  };

  const createNew = (direction: NoteDirection) => {
    if (!source) return;
    const entry = entries.get(direction);
    if (!entry) return;
    onCreate(source.id, direction, entry.freeCenter);
    hide();
  };

  // A finger has no hover to leave with: a tap anywhere else puts the "+" down.
  useDismiss({
    open: Boolean(active?.armed),
    inside: (target) => Boolean(layerRef.current?.contains(target)),
    onClose: hide,
  });

  const open = active && cardShown ? targets.find((target) => target.direction === active.direction) : undefined;
  useLayoutEffect(() => {
    const layer = layerRef.current?.getBoundingClientRect();
    const box = cardRef.current?.getBoundingClientRect();
    if (!layer || !box || !open) return setCardPlace(null);
    const taken = [...document.querySelectorAll(PANELS)].map((node) => {
      const area = node.getBoundingClientRect();
      return areaAt(area.left - layer.left, area.top - layer.top, area.width, area.height);
    }).filter((area) => area.right > area.left);
    const next = continueCardAt(areaAt(open.left, open.top, PLUS, PLUS), box, frame.viewport, taken);
    setCardPlace((current) => (current?.left === next.left && current.top === next.top ? current : next));
  }, [open, frame.viewport]);

  if (!eligible || !source) return null;

  /** Whether the press belongs to what lies under the ring around the "+", not to the "+". */
  const passes = (target: EdgeContinueTarget, event: React.PointerEvent) => {
    const rect = layerRef.current?.getBoundingClientRect();
    const resolve = connectDrag?.resolve;
    if (!rect || !resolve || event.button > 0) return false;
    const { camera, viewport } = frame;
    const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const onDisc = Math.hypot(at.x - target.left - PLUS / 2, at.y - target.top - PLUS / 2) <= DISC;
    const finger = event.pointerType === "touch";
    if (onDisc && !addsToSelection(event)) return false;
    const world = {
      x: camera.x + (at.x - viewport.width / 2) / camera.zoom,
      y: camera.y + (at.y - viewport.height / 2) / camera.zoom,
    };
    const board = {
      widgets: widgets as Widget[], layouts, widgetById: resolve,
      isCardOfKanban: (widget: Widget) => widget.type === "card" && !!widget.parentId && layouts.has(widget.parentId),
    };
    const under = bodyAt(board, world, [source.id]);
    if (under && under.id !== source.id) return finger ? middleOfSmall(under, world, camera.zoom) : true;
    return !finger && Boolean(lineAt(board, world, camera.zoom, "mouse", null, {
      max: settings.connectors.stubMax, ratio: settings.connectors.stubRatio,
    }));
  };

  const activeTarget = active
    ? targets.find((target) => target.direction === active.direction)
    : undefined;
  const activeEntry = active ? entries.get(active.direction) : undefined;
  const card =
    active && cardShown && activeTarget && activeEntry &&
    (activeEntry.decision.kind === "connect" || activeEntry.decision.kind === "duplicate")
      ? (cardPlace ?? { left: activeTarget.left + 48, top: activeTarget.top - 4 })
      : null;

  return (
    <div ref={layerRef} className="edge-continue-layer" role="group" aria-label={t("continue.layer")}>
      {targets.map((target) => {
        const entry = entries.get(target.direction);
        if (!entry) return null;
        const label = t(LABEL[target.direction]);
        const isActive = active?.direction === target.direction;
        const hasCard =
          entry.decision.kind === "connect" || entry.decision.kind === "duplicate";
        return (
          <IconButton
            key={target.direction}
            icon="plus"
            label={label}
            size="compact"
            variant="ghost"
            className="edge-continue"
            style={{ left: target.left, top: target.top }}
            selected={isActive}
            onPointerEnter={(event) => {
              if (event.pointerType === "touch") return;
              pointer.current = "mouse";
              if (!passes(target, event)) show(target.direction, false, "mouse");
            }}
            onPointerLeave={(event) => {
              // A lifted finger leaves too, and that says nothing about what it wants.
              if (event.pointerType === "touch") return;
              if (!isActive || !hasCard || !cardShown) hide();
              else {
                window.clearTimeout(timer.current);
                timer.current = window.setTimeout(hide, CARD_DELAY);
              }
            }}
            onFocus={() => {
              // A tap may bring focus along; the "+" it armed stays armed.
              if (!(armed.current && isActive)) show(target.direction, false, "keys");
            }}
            onBlur={() => {
              if (!isActive || !hasCard) hide();
            }}
            onPointerDown={(event) => {
              pointer.current = event.pointerType;
              suppressClick.current = false;
              if (event.button !== 0) return;
              const canvas = layerRef.current?.parentElement?.querySelector<HTMLElement>("canvas.layer.overlay");
              if (canvas && passes(target, event)) {
                suppressClick.current = true;
                event.preventDefault();
                hide();
                canvas.focus({ preventScroll: true });
                handOver(event.nativeEvent, canvas);
                return;
              }
              press.current = {
                direction: target.direction,
                x: event.clientX,
                y: event.clientY,
                dragging: false,
              };
              if (event.pointerType === "touch") {
                touched.current = true;
                event.preventDefault();
              }
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                /* automation without an active pointer */
              }
            }}
            onPointerMove={(event) => {
              const current = press.current;
              if (!current && event.pointerType !== "touch") {
                const over = passes(target, event);
                // The way to an open card leads across the ring.
                if (over && isActive && !(hasCard && cardShown)) hide();
                else if (!over && !isActive) show(target.direction, false, "mouse");
              }
              if (!current || !connectDrag || !source) return;
              if (!current.dragging) {
                // A few pixels are still a click on the "+"; past that it is a line.
                const slop = event.pointerType === "touch" ? TOUCH_SLOP : 4;
                if (Math.hypot(event.clientX - current.x, event.clientY - current.y) <= slop) return;
                current.dragging = true;
                hide();
                connectDrag.startConnect(source.id, sideOfDirection(current.direction), {
                  x: current.x,
                  y: current.y,
                });
              }
              // The canvas gesture reads only coordinates from the event.
              connectDrag.onPointerMove(event as unknown as React.PointerEvent<HTMLCanvasElement>);
            }}
            onPointerUp={() => {
              const current = press.current;
              press.current = null;
              const finger = touched.current;
              touched.current = false;
              if (current?.dragging && connectDrag) {
                suppressClick.current = true;
                connectDrag.onPointerUp();
              } else if (finger && current) {
                if (armed.current && isActive) {
                  dropDoubleClick();
                  execute(target.direction);
                } else {
                  armed.current = true;
                  show(target.direction, true, "touch");
                }
              }
            }}
            onPointerCancel={(event) => {
              if (touched.current) hide();
              touched.current = false;
              const current = press.current;
              press.current = null;
              if (current?.dragging && connectDrag) connectDrag.onPointerCancel(event);
            }}
            onClick={(event) => {
              // A key sends a click without a press; every other click follows one.
              if (event.detail > 0) {
                // Touch is handled on the release: the first tap arms, the second acts.
                if (pointer.current === "touch") return;
                if (suppressClick.current) {
                  suppressClick.current = false;
                  return;
                }
              }
              execute(target.direction);
            }}
          />
        );
      })}

      {active && activeTarget && activeEntry?.decision.kind === "clone" && (
        <div
          className="edge-continue-tip"
          role="status"
          style={(() => {
            // Beside the "+", on the side it continues, and always inside the viewport:
            // the ghost can be off-screen, the sentence about it cannot (P5).
            const horizontal = active.direction === "left" || active.direction === "right";
            const rawLeft = horizontal
              ? active.direction === "right"
                ? activeTarget.left + 44
                : activeTarget.left - TIP_WIDTH
              : activeTarget.left + 22 - TIP_WIDTH / 2;
            const rawTop = horizontal
              ? activeTarget.top + 22 - 14
              : active.direction === "down"
                ? activeTarget.top + 44
                : activeTarget.top - 32;
            return {
              left: Math.min(Math.max(8, rawLeft), Math.max(8, frame.viewport.width - TIP_WIDTH - 8)),
              top: Math.min(Math.max(8, rawTop), Math.max(8, frame.viewport.height - 36)),
              width: TIP_WIDTH,
              justifyContent: horizontal
                ? active.direction === "right"
                  ? "flex-start"
                  : "flex-end"
                : "center",
            };
          })()}
        >
          <span>{t(touching ? "continue.touchCreate" : TIP[active.direction])}</span>
        </div>
      )}

      {card && active && activeEntry && (
        <div
          ref={cardRef}
          className="edge-continue-card"
          style={card}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            pointer.current = "mouse";
            window.clearTimeout(timer.current);
          }}
          onPointerLeave={(event) => {
            // The browser sends this after every tap, before its click (UX-134).
            if (event.pointerType !== "touch") hide();
          }}
          onPointerDownCapture={() => {
            cardPressed.current = true;
          }}
          onClickCapture={(event) => {
            // A click whose press went to the "+" lands here when the card has appeared or
            // moved under the finger; it confirms nothing (UX-132).
            if (event.detail > 0 && !cardPressed.current) event.stopPropagation();
            cardPressed.current = false;
          }}
        >
          <p className="edge-continue-title">
            {activeEntry.decision.kind === "duplicate"
              ? t("continue.alreadyLinked")
              : t("continue.connect")}
          </p>
          <div className="edge-continue-actions">
            {activeEntry.decision.kind === "connect" && (
              <Button variant="secondary" size="compact" onClick={() => execute(active.direction)}>
                {t("continue.connectAction")}
              </Button>
            )}
            <Button variant="ghost" size="compact" onClick={() => createNew(active.direction)}>
              {t("continue.createNew")}
            </Button>
          </div>
          {!touching && <p className="edge-continue-hint">{t("continue.hint")}</p>}
          {touching && activeEntry.decision.kind === "connect" && (
            <p className="edge-continue-hint">{t("continue.touchConnect")}</p>
          )}
        </div>
      )}
    </div>
  );
}
