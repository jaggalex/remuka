import type { TogglePress } from "./additivePress";
import { ANCHOR_GAP, anchorsOf, placementOfCard } from "./canvasGeometry";
import type { ResizeCorner } from "./canvasGeometry";
import { onConnectRequest } from "./connectModeStore";
import type { ConnectDraft, GestureDeps } from "./gestureTypes";
import type { TableCellSelection } from "./tableCellSelection";
import { PORT_DOT, bodyAt } from "./hitTolerance";
import { connectorPath, isVisible, labelPoint, paintOrder, unionBox, visibleWorldRect } from "@remo/canvas";
import type { AlignmentGuide, ConnectorHandle, ConnectorPath, SnapTarget } from "@remo/canvas";
import type { WidgetPosition } from "@remo/doc";
import { canConnect, rotatedBounds } from "@remo/model";
import type { ConnectorSide, Rect, ShapeKind, Vec2, Widget } from "@remo/model";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const EMPTY_PREVIEW: ReadonlyMap<string, Partial<Widget>> = new Map();

type DragState =
  | { mode: "place"; start: Vec2 }
  /** The last pointer position: a pan adds up movements, so a wheel in the middle stays. */
  | { mode: "pan"; last: { x: number; y: number } }
  | {
      mode: "widget";
      origins: WidgetPosition[];
      start: { x: number; y: number };
      /** Union box of the lifted objects, which is what alignment snaps. */
      box: Rect;
      /** A table cell under the pointer that will take the selection on drop. */
      table?: {
        frameId: string;
        rowId: string;
        columnId: string;
        offset: { x: number; y: number };
      };
      /** The pointer is over a table header: the drop is refused, not free. */
      refused?: boolean;
    }
  | {
      /** A press on an empty cell: a click selects the cell, a drag becomes a marquee. */
      mode: "cellPress";
      start: { x: number; y: number };
      startScreen: { x: number; y: number };
      additive: boolean;
    }
  /** A finger stretches a range of table cells; `before` comes back if it is cancelled. */
  | { mode: "cellRange"; before: TableCellSelection }
  | {
      mode: "marquee";
      start: { x: number; y: number };
      additive: boolean;
      /** Set when the marquee is drawn inside a kanban: it targets that board's cards. */
      hostId?: string;
    }
  | { mode: "card"; kanbanId: string; cardId: string; offset: { x: number; y: number } }
  | {
      /** A column or lane carried by its title (ADR-244); a press that does not move is a click. */
      mode: "kanbanAxis";
      kanbanId: string;
      kind: "column" | "lane";
      id: string;
      from: number;
      start: { x: number; y: number };
      /** The last pointer point, for the release, which carries no event. */
      last: { x: number; y: number };
      moved: boolean;
    }
  | {
      mode: "resize";
      id: string;
      ids: string[];
      corner: ResizeCorner;
      origin: Rect;
      /** The last target box, so the release can pass the factors to the command. */
      target?: Rect;
      /** The kind keeps its proportion, so Shift cannot turn it off (ADR-249). */
      aspectLocked: boolean;
      /** The factors actually applied (after the minimum floor). */
      factors?: { x: number; y: number };
      /** The boxes as they were when the gesture started; the preview must not feed itself. */
      members: Array<{
        id: string;
        box: Rect;
        scalable: boolean;
        min: { width: number; height: number };
      }>;
      /** A single turned object resizes in its own axes (ADR-271, T18). */
      turned?: Widget;
    }
  | {
      /** The round handle is held: one pivot, one delta for the whole gesture. */
      mode: "rotate";
      members: Widget[];
      centre: Vec2;
      /** The angle of the press, in degrees. */
      start: number;
      /** The last applied delta, so the release writes what the preview showed. */
      delta: number;
      shift: boolean;
    }
  | { mode: "connect"; fromId: string; fromSide: ConnectorSide }
  | {
      /** A drag on the canvas with the shape tool armed (ADR-271). */
      mode: "shape";
      kind: ShapeKind;
      start: { x: number; y: number };
      startScreen: { x: number; y: number };
      /** Past the click threshold: the release creates a box instead of a default. */
      moved: boolean;
      /** The box as last previewed, so the release commits exactly what was seen. */
      rect?: Rect;
    }
  | {
      mode: "reattach";
      id: string;
      end: "start" | "end";
      otherItem: string;
      otherSide: ConnectorSide;
    }
  | {
      mode: "connector";
      id: string;
      /** Which handle is held, and what the line looked like when it started. */
      handle: ConnectorHandle["kind"] | "label";
      origin: Widget;
      path: ConnectorPath;
      /** For a bend: the axis it slides on and the two stub coordinates. */
      axis?: "x" | "y";
      from?: number;
      to?: number;
      /** For a corner flip: the corner it would move to. */
      at?: { x: number; y: number };
      alternate?: { x: number; y: number };
      /** For a rigid point, the stored waypoint being moved. */
      waypointId?: string;
      /** For a segment midpoint, the index where the new point is inserted. */
      segment?: number;
    }
  | null;


export function useGestureEnv(deps: GestureDeps) {
  const {
    camera,
    viewport,
    settings,
    widgets,
    layouts,
    selectedIds,
    isCardOfKanban,
    toWorld,
    boardRef,
    worldToScreenPoint,
    onCamera, cameraNow,
    onSelect,
    onMoveMany,
    onResizeMany,
    onRotateMany,
    onMoveCard,
    onMoveKanbanAxis, onColumnTitleClick,
    onMoveToCell,
    onCreateSticker,
    onAddCard,
    onConnect,
    onConnectorPatch,
    onAddWaypoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onLimit,
    onLockedEdit,
    onReattachEnd,
    onEdit,
    onCreateConnected,
    onCursor,
    onToggleCheck,
    creationTool = null,
    readOnly = false,
  } = deps;

  const dragRef = useRef<DragState>(null);
  /** Live card position: state drives painting, the ref is what commits on drop. */
  const cardPreviewRef = useRef<{ cardId: string; x: number; y: number } | null>(null);
  /** Live connector draft: state paints it, the ref commits the link. */
  const connectDraftRef = useRef<ConnectDraft | null>(null);
  /**
   * Where an anchor press began.
   *
   * A press on an anchor is two gestures: a click adds a connected note, a drag
   * draws a line to another object. The threshold is what tells them apart, so the
   * first few pixels of movement are not enough to cancel the click.
   */
  const anchorPressRef = useRef<{
    fromId: string;
    side: ConnectorSide;
    x: number;
    y: number;
    moved: boolean;
    /** The selection a click makes instead: the dot lies on another object (ADR-365 §4). */
    select?: string[];
  } | null>(null);
  /** A click with Shift, Ctrl or ⌘ that waits for its release (ADR-372). */
  const togglePressRef = useRef<TogglePress | null>(null);
  /** Live marquee rectangle: state paints it, the ref commits the selection. */
  const marqueeRef = useRef<Rect | null>(null);
  /** Live drag offset: the preview paints it, the ref commits the move on drop. */
  const dragDeltaRef = useRef<{ dx: number; dy: number } | null>(null);

  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [dragPreview, setDragPreview] = useState<{ cardId: string; x: number; y: number } | null>(
    null,
  );
  const [hoverCell, setHoverCell] = useState<{ columnId: string; swimlaneId: string } | null>(
    null,
  );
  const [tableHover, setTableHover] = useState<{
    frameId: string;
    rowId: string;
    columnId: string;
  } | null>(null);
  const [tableRefused, setTableRefused] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  /** The shape the pointer is drawing right now (ADR-271); the overlay paints it. */
  const [shapeDraft, setShapeDraft] = useState<{ rect: Rect; kind: ShapeKind } | null>(null);
  /** The angle plate while the round handle is held. */
  const [rotationDraft, setRotationDraft] = useState<{
    angle: number;
    x: number;
    y: number;
  } | null>(null);
  /** The pointer is over the round handle; the overlay changes the cursor. */
  const [rotationHover, setRotationHover] = useState(false);
  /**
   * The gesture in flight, as patches on stored widgets (ADR-051).
   *
   * Dragging writes positions, resizing writes a box, reshaping a line writes its
   * bend or curve. Everything downstream — the painter, hit-testing, connector
   * endpoints, reshape handles — reads this one map, so a preview can never again be
   * drawn in one place and measured in another.
   */
  const [preview, setPreview] = useState(EMPTY_PREVIEW);
  /** The same map for handlers that must not wait for a render. */
  const previewLive = useRef(EMPTY_PREVIEW);
  /**
   * One preview commit per animation frame (ADR-212 step 1).
   *
   * A trackpad or a gaming mouse sends pointer moves faster than the screen refreshes.
   * Repainting the board for every event buys nothing visible and spends the frame
   * budget that the paint itself needs; the last position of the frame is the one a
   * person can actually see. The handlers keep reading `previewLive`, so hit-testing
   * and the drop stay exact, and a release cancels the pending frame before it clears.
   */
  const previewFrame = useRef<number | null>(null);
  const paintPreview = useCallback(() => {
    previewFrame.current = null;
    setPreview(previewLive.current);
  }, []);
  const applyPreview = useCallback(
    (next: ReadonlyMap<string, Partial<Widget>>) => {
      previewLive.current = next;
      if (previewFrame.current !== null) return;
      previewFrame.current = requestAnimationFrame(paintPreview);
    },
    [paintPreview],
  );
  const clearPreview = useCallback(() => {
    if (previewFrame.current !== null) {
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = null;
    }
    previewLive.current = EMPTY_PREVIEW;
    setPreview(EMPTY_PREVIEW);
  }, []);
  useEffect(
    () => () => {
      if (previewFrame.current !== null) cancelAnimationFrame(previewFrame.current);
    },
    [],
  );

  /** Ids being dragged right now — the "in hand" shadow applies to exactly these. */
  const [dragIds, setDragIds] = useState<string[]>([]);
  /** Roots of the gesture, which are the only ones that leave a ghost behind. */
  const [dragGhostIds, setDragGhostIds] = useState<string[]>([]);
  /** Alignment lines for the current drag; empty when nothing is near enough. */
  const [guides, setGuides] = useState<AlignmentGuide[]>([]);
  /** The floored block size while a resize is stopped at a minimum (ADR-211). */
  const [resizeLimit, setResizeLimit] = useState<{ width: number; height: number } | null>(null);

  /**
   * Object under the pointer.
   *
   * Connector anchors appear on the hovered note rather than on everything selected:
   * four dots on every selection, on top of the resize handles, is a lot of noise for
   * an affordance that is only useful while you are about to drag from one.
   */
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** Live connector being dragged from the selection's anchor, if any. */
  const [connectDraft, setConnectDraft] = useState<ConnectDraft | null>(null);
  /** A click on a port with no candidate waits for the next click (ADR-080). */
  const [connectPending, setConnectPending] = useState(false);
  const connectPendingRef = useRef<{
    fromId: string;
    /** Absent when the mode began from a button: the line leaves the side facing the pointer. */
    fromSide?: ConnectorSide;
  } | null>(null);

  /**
   * The anchor the pointer is over.
   *
   * It is painted filled so the four dots read as four buttons, and a click (without
   * a drag) grows a connected note from that side — the same action as the bar's
   * arrow buttons (ADR-035).
   */
  const [hoverAnchor, setHoverAnchor] = useState<{ id: string; side: ConnectorSide } | null>(
    null,
  );


  const widgetIndex = useMemo(() => {
    const index = new Map<string, Widget>();
    for (const widget of widgets) index.set(widget.id, widget);
    return index;
  }, [widgets]);

  const widgetById = useCallback(
    (id: string) => {
      const widget = widgetIndex.get(id);
      if (!widget) return undefined;
      const card = placementOfCard(layouts, id);
      const placed = card
        ? { ...widget, x: card.x, y: card.y, width: card.width, height: card.height }
        : widget;
      const patch = preview.get(id);
      return patch ? { ...placed, ...patch } : placed;
    },
    [layouts, preview, widgetIndex],
  );

  const alignmentTargets = useCallback(
    (exclude: readonly string[]): SnapTarget[] => {
      const visible = visibleWorldRect(camera, viewport);
      const skip = new Set(exclude);
      const boxes: SnapTarget[] = [];
      const intersects = (box: Rect) =>
        box.x < visible.x + visible.width &&
        box.x + box.width > visible.x &&
        box.y < visible.y + visible.height &&
        box.y + box.height > visible.y;

      for (const widget of widgets) {
        if (skip.has(widget.id)) continue;
        if (widget.type === "connector" || isCardOfKanban(widget)) continue;
        if (!isVisible(widget, visible)) continue;
        // Snapping and guides follow the described rectangle: a turned object aligns
        // by the box a person sees it inside (ADR-271, T18).
        boxes.push(rotatedBounds(widget));
      }

      for (const layout of layouts.values()) {
        const box = { x: layout.left, y: layout.top, width: layout.width, height: layout.height };
        if (!intersects(box)) continue;
        for (const column of layout.columns) {
          boxes.push({
            x: column.left,
            y: layout.top + layout.headerHeight,
            width: column.width,
            height: layout.height - layout.headerHeight,
            // Grid edges only: a column's centre is where its cards sit, not a line
            // a note should jump to.
            centers: false,
          });
        }
      }

      return boxes;
    },
    [camera, isCardOfKanban, layouts, viewport, widgets],
  );


  /**
   * Connector whose label chip is under the point.
   *
   * The chip is its own grab target: it can sit away from the line on purpose, so
   * "click the text to move the text" has to work without selecting the line first
   * (ADR-043). Measured with the same font the painter uses, because a hit area that
   * does not match the chip is a hit area you have to guess at. `reach` is how far from
   * the chip's centre a finger may land at least, in world units (ADR-365).
   */
  const connectorLabelAt = useCallback(
    /** `reach` is added to the painted chip on every side; `only` asks about one line. */
    (world: { x: number; y: number }, reach = 0, only?: string): string | null => {
      const ctx = boardRef.current?.getContext("2d");
      if (!ctx) return null;
      for (const widget of [...paintOrder(widgets)].reverse()) {
        if (widget.type !== "connector" || (only && widget.id !== only)) continue;
        const label = widget.content?.trim();
        if (!label) continue;
        const live = widgetById(widget.id) ?? widget;
        const path = connectorPath(live, widgetById, {
          max: settings.connectors.stubMax,
          ratio: settings.connectors.stubRatio,
        });
        if (!path) continue;

        const at = labelPoint(path, live.labelAt);
        const size = live.style?.fontSize ?? 13;
        ctx.font = `500 ${size}px ${settings.text.fontFamily}`;
        const width = ctx.measureText(label).width + size * 0.92;
        const height = size * 1.6;
        if (
          Math.abs(world.x - at.x) <= width / 2 + reach &&
          Math.abs(world.y - at.y) <= height / 2 + reach
        ) {
          return widget.id;
        }
      }
      return null;
    },
    [settings.connectors.stubMax, settings.connectors.stubRatio, settings.text.fontFamily, widgetById, widgets],
  );


  /**
   * Start moving a set of objects.
   *
   * The union box is captured once, at the start: that is what alignment snaps, and
   * recomputing it from the moved widgets would feed the snap back into itself.
   */
  const beginWidgetDrag = useCallback(
    (ids: readonly string[], world: { x: number; y: number }) => {
      // A reader selects, pans and reads; nothing is lifted.
      if (readOnly) return;
      // A frame carries its contents, so they move in the preview too — otherwise
      // the frame would slide away and its stickies would wait for the drop.
      const lifted = new Set(ids);
      let grew = true;
      while (grew) {
        grew = false;
        for (const widget of widgets) {
          if (widget.parentId && lifted.has(widget.parentId) && !lifted.has(widget.id)) {
            lifted.add(widget.id);
            grew = true;
          }
        }
      }

      // A locked object travels with the selection: the lock protects what the object
      // is (size, text, links), not where it stands (ADR-210, amending ADR-040).
      const origins = widgets
        .filter((widget) => lifted.has(widget.id) && !isCardOfKanban(widget))
        .map((widget) => ({ id: widget.id, x: widget.x, y: widget.y }));
      if (!origins.length) return;
      const box =
        unionBox(
          origins.map((origin) => {
            const widget = widgetById(origin.id);
            return widget
              ? rotatedBounds({ ...widget, x: origin.x, y: origin.y })
              : { x: origin.x, y: origin.y, width: 0, height: 0 };
          }),
        ) ?? { x: world.x, y: world.y, width: 0, height: 0 };

      dragRef.current = { mode: "widget", origins, start: world, box };
      setDragIds(origins.map((origin) => origin.id));
      setDragGhostIds(origins.filter((origin) => ids.includes(origin.id)).map((origin) => origin.id));
      setGuides([]);
    },
    [isCardOfKanban, readOnly, widgetById, widgets],
  );


  /** The selected object's anchor the pointer is in, if any. */
  const anchorNear = useCallback(
    (world: { x: number; y: number }): { id: string; side: ConnectorSide } | null => {
      if (selectedIds.length !== 1) return null;
      const widget = widgetById(selectedIds[0]!);
      if (!widget || !canConnect(widget)) return null;
      const reach = 13 / camera.zoom;
      const gap = ANCHOR_GAP / camera.zoom;
      for (const anchor of anchorsOf(widget, gap)) {
        const distance = Math.hypot(anchor.x - world.x, anchor.y - world.y);
        if (distance > reach) continue;
        // The port lights up only where a press would take it (ADR-365 §4).
        if (distance * camera.zoom > PORT_DOT) {
          const under = bodyAt({ widgets, layouts, isCardOfKanban, widgetById }, world, selectedIds);
          if (under && under.id !== widget.id) continue;
        }
        return { id: widget.id, side: anchor.side };
      }
      return null;
    },
    [camera.zoom, isCardOfKanban, layouts, selectedIds, widgetById, widgets],
  );


  const lastCursorSent = useRef(0);

  const publishCursor = useCallback(
    (world: { x: number; y: number } | null) => {
      const now = Date.now();
      if (world && now - lastCursorSent.current < 40) return;
      lastCursorSent.current = now;
      onCursor(world);
    },
    [onCursor],
  );


  // «Connect» on the bar, in the panel or in the search starts the same mode (ADR-367).
  useEffect(
    () =>
      onConnectRequest((fromId) => {
        const source = widgetById(fromId);
        if (readOnly || !source || !canConnect(source)) return;
        const right = anchorsOf(source).find((anchor) => anchor.side === "right")!;
        connectPendingRef.current = { fromId };
        connectDraftRef.current = { fromId, fromSide: "right", x: right.x, y: right.y };
        setConnectPending(true);
        setConnectDraft(connectDraftRef.current);
      }),
    [readOnly, widgetById],
  );

  useEffect(() => {
    if (!connectPending) return;
    const leave = () => {
      connectPendingRef.current = null;
      connectDraftRef.current = null;
      setConnectPending(false);
      setConnectDraft(null);
    };
    // The right to write may go while the line waits for its other end.
    if (readOnly) return leave();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A dialog opened over the mode, such as the command search, closes first.
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return;
      event.preventDefault();
      // Escape leaves the mode first; the selection it began from stays.
      event.stopImmediatePropagation();
      leave();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [connectPending, readOnly]);

  // Escape disarms the tool, so its absence is the cancel: the draft and the gesture
  // go, and the release has nothing to commit (ADR-271).
  const shapeArmed = creationTool?.tool === "shape";
  useEffect(() => {
    if (shapeArmed) return;
    if (dragRef.current?.mode === "shape") dragRef.current = null;
    setShapeDraft(null);
  }, [shapeArmed]);
  return {
    camera,
    viewport,
    settings,
    widgets,
    layouts,
    selectedIds,
    isCardOfKanban,
    toWorld,
    boardRef,
    worldToScreenPoint,
    onCamera, cameraNow,
    onSelect,
    onMoveMany,
    onResizeMany,
    onRotateMany,
    onMoveCard,
    onMoveKanbanAxis, onColumnTitleClick,
    onMoveToCell,
    onCreateSticker,
    onAddCard,
    onConnect,
    onConnectorPatch,
    onAddWaypoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onLimit,
    onLockedEdit,
    onReattachEnd,
    onEdit,
    onCreateConnected,
    onCursor,
    onToggleCheck,
    creationTool,
    readOnly,
    dragRef,
    cardPreviewRef,
    connectDraftRef,
    anchorPressRef,
    togglePressRef,
    marqueeRef,
    dragDeltaRef,
    cursor,
    setCursor,
    dragPreview,
    setDragPreview,
    hoverCell,
    setHoverCell,
    tableHover,
    setTableHover,
    tableRefused,
    setTableRefused,
    marquee,
    setMarquee,
    shapeDraft,
    setShapeDraft,
    rotationDraft,
    setRotationDraft,
    rotationHover,
    setRotationHover,
    preview,
    setPreview,
    previewLive,
    applyPreview,
    clearPreview,
    dragIds,
    setDragIds,
    dragGhostIds,
    setDragGhostIds,
    guides,
    resizeLimit,
    setResizeLimit,
    setGuides,
    hoverId,
    setHoverId,
    connectDraft,
    setConnectDraft,
    connectPending,
    setConnectPending,
    connectPendingRef,
    hoverAnchor,
    setHoverAnchor,
    widgetIndex,
    widgetById,
    alignmentTargets,
    connectorLabelAt,
    beginWidgetDrag,
    anchorNear,
    lastCursorSent,
    publishCursor,
  };
}

/**
 * Everything the pointer handlers share: live refs, the state that paints, the derived
 * lookups and the small actions built on them.
 *
 * One object, so each phase of a gesture can be a plain function of (env, event) instead
 * of a closure over two hundred lines of hook scope (ADR-093/Q4.2).
 */
export type GestureEnv = ReturnType<typeof useGestureEnv>;

/** Pointer capture keeps the drag alive outside the canvas. */
export function capture(event: React.PointerEvent<HTMLElement>): void {
  try {
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
  } catch {
    /* no active pointer (automation/tests) — drag state is enough */
  }
}
