import { Button } from "@remo/ui";
import { moveColumn, moveSwimlane, setLineFormat } from "@remo/doc";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  layoutKanban,
  screenToWorld,
  visibleWorldRect,
  type KanbanLayout,
  kanbanContains,
  kanbanTitleAt,
} from "@remo/canvas";
import { cameraStore, useCamera } from "./cameraStore";
import { useSecondaryClick } from "./useSecondaryClick";
import type {
  BoardConnection,
  BoardDocument,
  ConnectorPatch,
  NoteDirection,
  Presence,
  WidgetPosition,
  WidgetRect,
} from "@remo/doc";
import { GatherPreview } from "./GatherPreview";
import { useGatherPreview } from "./gatherPreviewStore";
import { useViewportSize } from "./useViewportSize";
import {
  type Tag,
  type ConnectorSide,
  type KanbanState,
  type TextDeltaOp,
  type TextMarks,
  type Rect,
  type Vec2,
  type TurnOptions,
  type Widget,
} from "@remo/model";
import { InlineEditor } from "./InlineEditor";
import { EditorSideTag } from "./EditorSideTag";
import { TableHeaderLayer } from "./TableHeaderLayer";
import { KanbanTitleEditor, measureText } from "./KanbanTitleEditor";
import { KanbanColumnMenus, useColumnTitleMenu } from "./KanbanColumnMenus";
import { useTableCellMenu } from "./TableCellMenu";
import { CanvasTableLayer } from "./CanvasTableLayer";
import { placedWidget, type ContinuePreview } from "./canvasGeometry";
import { useGestures } from "./useGestures";
import type { CreationTool } from "./gestureTypes";
import { ShapeDraftOverlay } from "./ShapeDraftOverlay";
import { useCameraGestures } from "./useCameraGestures";
import { useCanvasPainting } from "./useCanvasPainting";
import { useBoardCameraFit, type FitObjects } from "./useBoardCameraFit";
import { useCanvasProbe } from "./useCanvasProbe";
import { CanvasHud } from "./CanvasHud";
import { CanvasHint } from "./CanvasHint";
import { BoardSelectionBadge } from "./BoardSelectionBadge";
import { useVisibleSelection } from "./proposalStore";
import { PresentationLayer } from "./PresentationLayer";
import { SocialLayer } from "./SocialLayer";
import { VoteLayer } from "./VoteLayer";
import type { VoteSession } from "./api";
import { useFloatingBars } from "./useFloatingBars";
import { ImageIntake } from "./ImageUploads";
import { ImageLightbox } from "./ImageLightbox";
import { ImagePanel } from "./object-panel/ImagePanel";
import { isEditable } from "./editable";
import { useDeckPaint } from "./deckPaint";
import { canvasCursor } from "./cursorIcons";

export { isEditable };
import type { ContextTarget } from "./canvasTargets";
import { KanbanAddCardLayer } from "./KanbanAddCardLayer";
import { editorTargetFor } from "./editorTarget";
import { ConnectorBar, type ConnectorBarActions } from "./ConnectorBar";
import { StickyLayer } from "./StickyLayer";
import type { StickyBarActions } from "./StickyBar";
import { SectionAnswersLayer } from "./SectionAnswersLayer";
import { EdgeContinueLayer } from "./EdgeContinueLayer";
import { ResizeLimitTag } from "./ResizeLimitTag";
import { MoreBar } from "./object-panel/MoreBar";
import { MultiSelectBar } from "./object-panel/MultiSelectBar";
import { menuTargetAt, useMultiSelecting } from "./multiSelect";
import { useCoarsePointer } from "./useCoarsePointer";
import { useLongPress } from "./useLongPress";
import { hitTolerance, lastPointer } from "./hitTolerance";
import { ArrangeBar, type ArrangeBarActions } from "./ArrangeBar";
import { useI18n } from "./i18n";
import { useEditorFormatting } from "./useEditorFormatting";
import type { BoardSettings } from "./settings";
/** Background grid style. A view preference, not a document property. */
export type GridStyle = "off" | "lines" | "dots";

interface Props {
  /** Board name from the document, exposed to the dev probe. */
  boardTitle: string;
  board: BoardDocument;
  connection: BoardConnection | null;
  canFacilitate: boolean;
  meId: string | null;
  canComment: boolean;
  canManage: boolean;
  /** A counter from the rail: start comment placement (ADR-119). */
  commentRequest: number;
  fitObjectsRef: React.Ref<FitObjects>;
  widgets: Widget[];
  /** groupId → name, painted above a named cluster (ADR-101). */
  groupNames: Record<string, string>;
  /** Board tag vocabulary, used by the selection badge (ADR-102). */
  tags: Record<string, Tag>;
  kanbanStates: Record<string, KanbanState>;
  selectedIds: readonly string[];
  onSelect: (ids: string[]) => void;
  /** A transient line under the canvas; table size and merge messages use it. */
  onNotice?: (text: string) => void;
  onMoveMany: (positions: WidgetPosition[]) => void;
  /** Drop a selection into a table cell (ADR-196). */
  onMoveToCell: (frameId: string, rowId: string, columnId: string, ids: string[], offset: { x: number; y: number }) => void;
  /** Commit a resize gesture: one transaction, one undo step. */
  onResizeMany: (rects: WidgetRect[], scale?: { from: Rect; kx: number; ky: number }) => void;
  /** Commit a turn gesture: one transaction for the whole selection (ADR-271). */
  onRotateMany: (ids: readonly string[], delta: number, options?: TurnOptions) => void;
  onMoveCard: (kanbanId: string, cardId: string, columnId: string, swimlaneId: string, beforeCardId: string | null) => void;
  onCreateSticker: (at: Vec2) => void;
  onAddCard: (kanbanId: string, columnId: string, swimlaneId: string) => void;
  onAddColumn: (kanbanId: string) => void;
  /** Join two objects; the canvas starts this from the selection's anchor. */
  onConnect: (
    fromId: string,
    toId: string,
    sides: { startSide: ConnectorSide; endSide: ConnectorSide },
  ) => string | null;
  /** Who else is in the room; only their cursors are drawn (never our own). */
  presence: Presence[];
  onCursor: (cursor: { x: number; y: number } | null) => void;
  /** Right-click on a kanban header or a card; coordinates are client-space. */
  openColumn?: Extract<ContextTarget, {kind: "column"}>;
  onContextMenu: (
    target: ContextTarget,
    point: { x: number; y: number; world: { x: number; y: number } },
  ) => void;
  /** Text of every widget, so the inline editor opens with the current value. */
  textOf: (id: string, side?: "front" | "back") => string;
  /** Formatted text of a widget, for the editor's initial content. */
  deltaOf: (id: string, side?: "front" | "back") => TextDeltaOp[];
  onSetText: (id: string, delta: TextDeltaOp[], side?: "front" | "back", base?: TextDeltaOp[]) => void;
  /** Note properties shown in the floating bar, and what each control does. */
  stickyActions: StickyBarActions;
  /** Marks common to the whole note, or null when they differ. */
  noteMarks: (id: string, side?: "front" | "back") => TextMarks | null;
  /** Auto-create a connected note beside `id` and start editing it. */
  onCreateConnected: (
    id: string,
    direction: NoteDirection,
    center?: { x: number; y: number },
  ) => void;
  /** Connector properties shown when a line is selected. */
  connectorActions: ConnectorBarActions;
  /** Arrange the multi-selection: six edges, two distributions, grouping and More. */
  arrangeActions: ArrangeBarActions;
  /** Commit a reshaped line (bend, curve or label position) as one undo step. */
  onConnectorPatch: (id: string, patch: ConnectorPatch) => void;
  /** ADR-077 waypoint commands: one gesture, one undo entry. */
  onAddWaypoint: (id: string, x: number, y: number, index?: number) => boolean;
  onMoveWaypoint: (id: string, waypointId: string, x: number, y: number) => void;
  onDeleteWaypoint: (id: string, waypointId: string) => void;
  onLimit: () => void;
  onLockedEdit: (id: string) => void;
  onReattachEnd: (
    id: string,
    end: "start" | "end",
    item: string,
    side?: ConnectorSide,
  ) => void;
  /** Point walked with the keyboard; painted with a focus ring. */
  focusedWaypoint: { connectorId: string; waypointId: string } | null;
  /** Widget being edited; owned by the app so a toolbar button can trigger it. */
  editingId: string | null;
  /** The side the editor was opened on; a section flip must not move the caret. */
  editingSide: "front" | "back";
  onEdit: (id: string | null, side?: "front" | "back") => void;
  /** Changes whenever a new template is loaded; used to fit once per load. */
  fitKey: string;
  /** Frames whose answers are confirmed shown (ADR-320). */
  answersVisible: readonly string[];
  onGoToSection: (frameId: string) => void;
  /** The socket is connected; the show/hide command needs the server. */
  connected: boolean;
  synced: boolean;
  /** Background grid: a view preference, never part of the document. */
  grid: GridStyle;
  /** The bottom-centre hint may be shown: no voting line owns that slot. */
  hintAllowed: boolean;
  suggestSeries: boolean;
  /** Grid step, snap distance, fonts and other tunables (ADR-032). */
  settings: BoardSettings;
  readOnly?: boolean;
  creationTool?: CreationTool | null;
  /** The open voting session, painted on the objects it covers (ADR-115). */
  voteSession: VoteSession | null;
  voteBusy: boolean;
  voteOffset: number;
  /** The shared timer's deadline while it runs; a pinned session ends with it (ADR-117). */
  voteTimerEndsAt: string | null;
  /** A once-a-second value while the timer runs: the canvas timer must repaint. */
  timerLeft: number;
  onVote: (objectId: string) => void;
  onWithdrawVote: (objectId: string) => void;
  onOpenVote: () => void;
  /** Presentation, discussion and reactions are opened from the header (spec §10, П1). */
  presentationOpen: boolean;
  onPresentationOpen: (value: boolean) => void;
  onPresentationExport?: () => void;
  commentsOpen: boolean;
  onCommentsOpen: (value: boolean) => void;
  onCommentsUnread: (value: number) => void;
  reactionRequest: { emoji: string; at: number } | null;
}
/** What the pointer was over when the context menu was requested. */
export type { ContextTarget } from "./canvasTargets";
const EMPTY_SELECTION: readonly string[] = [];
/** The overlay repaints cursors and drag previews without redrawing document objects. */
export function BoardCanvas({
  boardTitle,
  board,
  connection,
  canFacilitate,
  meId,
  canComment,
  canManage,
  commentRequest, fitObjectsRef,
  widgets,
  groupNames,
  tags,
  kanbanStates,
  selectedIds,
  onSelect,
  onNotice,
  onMoveMany, onMoveToCell,
  onResizeMany,
  onRotateMany,
  onMoveCard,
  onCreateSticker,
  onAddCard,
  onAddColumn,
  onConnect,
  presence,
  onCursor,
  onContextMenu, openColumn,
  textOf,
  deltaOf,
  onSetText,
  stickyActions,
  noteMarks,
  onCreateConnected,
  connectorActions,
  arrangeActions,
  onConnectorPatch,
  onAddWaypoint,
  onDeleteWaypoint,
  onLimit, onLockedEdit,
  onMoveWaypoint,
  onReattachEnd,
  focusedWaypoint,
  editingId,
  editingSide,
  onEdit,
  fitKey, answersVisible, onGoToSection, connected, synced,
  grid,
  hintAllowed, suggestSeries,
  settings,
  readOnly = false,
  creationTool,
  voteSession,
  voteBusy,
  voteOffset,
  voteTimerEndsAt,
  timerLeft,
  onVote,
  onWithdrawVote,
  onOpenVote,
  presentationOpen, onPresentationOpen, onPresentationExport,
  commentsOpen,
  onCommentsOpen,
  onCommentsUnread,
  reactionRequest,
}: Props) {
  const { t } = useI18n();
  /** A live presentation hides state marks that are not content (ADR-193). */
  const [presenting, setPresenting] = useState(false);
  /** The edge "+" preview, painted by the overlay until the click (ADR-195). */
  const [continuePreview, setContinuePreview] = useState<ContinuePreview | null>(null);
  // The canvas owns the camera subscription: panning repaints this component, not the
  // forty-four hooks above it in BoardApp (review P6).
  const camera = useCamera();
  const setCamera = cameraStore.set;
  const boardRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const viewport = useViewportSize(wrapRef);
  const cellMenu = useTableCellMenu(widgets, camera, viewport, selectedIds, readOnly);
  /** One layout per kanban, shared by painting and hit-testing. */
  const layouts = useMemo(() => {
    const map = new Map<string, KanbanLayout>();
    for (const widget of widgets) {
      if (widget.type !== "kanban") continue;
      const state = kanbanStates[widget.id];
      if (!state) continue;
      const cards = widgets.filter((w) => w.parentId === widget.id);
      map.set(widget.id, layoutKanban(widget, cards, state));
    }
    return map;
  }, [kanbanStates, widgets]);

  /**
   * Geometry of a widget, with kanban cards resolved to their cell.
   *
   * A card stores no coordinates of its own (`x`/`y` are null in the source data;
   * its place comes from the matrix, ADR-006), so anything that needs a card's box —
   * connector endpoints and the connector anchor — has to read it from the layout.
   * Without this a card's box is at the canvas origin and both the anchor and any
   * line to it would be drawn in the wrong place.
   */
  const cardTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const widget of widgets) {
      if (widget.type === "card") map.set(widget.id, widget.title ?? widget.content ?? "");
    }
    return map;
  }, [widgets]);

  const isCardOfKanban = useCallback(
    (widget: Widget) => widget.type === "card" && !!widget.parentId && layouts.has(widget.parentId),
    [layouts],
  );

  /**
   * A checkbox on the board: one command, one undo step (ADR-252 §8).
   *
   * The line's own format is kept and only `checked` flips, so tapping a checklist item
   * never changes its level or kind. A viewer has no pointer path here at all, and a
   * locked object refuses inside `setLineFormat` as well.
   */
  const onToggleCheck = useCallback(
    (id: string, line: number) => {
      const widget = widgets.find((entry) => entry.id === id);
      const format = widget?.lines?.[line];
      if (!widget || !format || format.block !== "check") return;
      setLineFormat(board, id, line, {
        block: "check",
        indent: format.indent || undefined,
        checked: !format.checked,
      });
    },
    [board, widgets],
  );

  /** Pointer client coordinates to board units, for the gesture machine and the menu. */
  const toWorld = useCallback(
    (event: { clientX: number; clientY: number }) => {
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return screenToWorld(
        camera,
        { x: 0, y: 0, width: rect.width, height: rect.height },
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
      );
    },
    [camera],
  );

  const columnMenu = useColumnTitleMenu(onContextMenu);
  const rightClick = useSecondaryClick();
  const gestures = useGestures({ onColumnTitleClick: columnMenu.schedule,
    // Columns and lanes are carried by their titles (ADR-244); the move is one command.
    onMoveKanbanAxis: (kanbanId, kind, id, index) =>
      kind === "column" ? moveColumn(board, kanbanId, id, index) : moveSwimlane(board, kanbanId, id, index),
    camera,
    onCamera: setCamera, cameraNow: cameraStore.get,
    viewport,
    settings,
    widgets,
    layouts,
    selectedIds,
    isCardOfKanban,
    toWorld,
    boardRef,
    worldToScreenPoint: (point) => {
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (point.x - camera.x) * camera.zoom + rect.width / 2 + rect.left,
        y: (point.y - camera.y) * camera.zoom + rect.height / 2 + rect.top,
      };
    },
      onSelect,
    onMoveMany,
    onMoveToCell,
    onResizeMany,
    onRotateMany,
    onMoveCard,
    onCreateSticker,
    onAddCard,
    onConnect,
    onConnectorPatch,
    onAddWaypoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onLimit, onLockedEdit,
    onReattachEnd,
    onEdit,
    onCreateConnected,
    onCursor,
    onToggleCheck,
    creationTool,
    readOnly,
  });

  const {
    cursor,
    connectDraft,
    hoverAnchor,
    resizeLimit,
    rotationHover,
    resolve: widgetById,
    clearHover,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDoubleClick,
  } = gestures;
  /* ------------------------------------------------------------- painting -- */
  const visibleSelection = useVisibleSelection(selectedIds);
  const choosing = useMultiSelecting();
  const touched = useCoarsePointer() && !readOnly && !choosing && visibleSelection.length === 1
    ? widgetById(visibleSelection[0]!) : undefined;
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  const painted = useMemo(() => hidden?.size ? widgets.filter(w => !hidden.has(w.id)) : widgets, [hidden, widgets]);
  const { paintStats, cursorView, palette } = useCanvasPainting({
    boardRef, overlayRef,
    viewport, camera,
    settings, grid,
    widgets: painted,
    layouts,
    cardTitles,
    groupNames,
    tags,
    selectedIds: hidden ? EMPTY_SELECTION : visibleSelection,
    gestures,
    isCardOfKanban,
    presence,
    editingId,
    focusedWaypoint,
    kanbanStates,
    clock: timerLeft,
    presenting,
    deck: useDeckPaint(board),
    continuePreview,
    anchorsOf: touched && !touched.locked ? touched.id : null,
    t,
  });

  useCanvasProbe({
    boardTitle, board,
    camera,
    viewport,
    layouts,
    presence,
    selectedIds,
    connectDraft,
    widgets,
    textOf,
    isCardOfKanban,
    preview: gestures.preview,
    boardRef,
    paintStats, cursors: cursorView,
    setDelta: onSetText,
    setLineFormat: (id, line, format) => setLineFormat(board, id, line, format),
  });

  /**
   * Resolve a right-click to the smallest actionable thing under the cursor:
   * a card wins over its column, a header band wins over the board body.
   */
  const resolveContextTarget = (
    event: React.MouseEvent<HTMLCanvasElement>,
  ): ContextTarget =>
    menuTargetAt({
      world: toWorld(event),
      widgets,
      layouts,
      selectedIds,
      isCardOfKanban,
      resolve: widgetById,
      connector: {
        tolerance: hitTolerance("line", lastPointer()) / camera.zoom,
        stubMax: settings.connectors.stubMax,
        stubRatio: settings.connectors.stubRatio,
      },
    });

  const editorTarget = useMemo(() => {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return editorTargetFor({
      editingId, side: editingSide, widgets, layouts, camera, settings, deltaOf, widgetById, rect, palette,
    });
  }, [camera, deltaOf, editingId, layouts, palette, settings, widgetById, widgets]);

  /**
   * Keep the note being edited on screen.
   *
   * A chain grown with Tab walks off the right edge after a few notes, and the editor
   * would open outside the viewport. Centring the camera on the note keeps the flow
   * going without the person having to pan.
   */
  const centredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!editingId) return;
    // Once per editing session: panning while a note is open must not snap back.
    if (centredFor.current === editingId) return;
    const stored = widgets.find((w) => w.id === editingId);
    if (!stored) return;
    // A kanban card's box is its placement, not its stored x/y: a new card is stored at
    // (0, 0), and reading that panned the camera to the middle of the room (ADR-113).
    const widget = placedWidget(stored, layouts);
    const visible = visibleWorldRect(camera, viewport);
    const margin = 40 / camera.zoom;
    const left = widget.x - widget.width / 2;
    const top = widget.y - widget.height / 2;
    const inside =
      left >= visible.x + margin &&
      top >= visible.y + margin &&
      left + widget.width <= visible.x + visible.width - margin &&
      top + widget.height <= visible.y + visible.height - margin;
    centredFor.current = editingId;
    if (!inside) setCamera({ ...camera, x: widget.x, y: widget.y });
  }, [camera, editingId, layouts, setCamera, viewport, widgets]);

  useCameraGestures(wrapRef, overlayRef, camera);
  useLongPress(wrapRef);
  const { fit, zoomBy } = useBoardCameraFit({
    camera,
    setCamera,
    viewport,
    widgets,
    selectedIds,
    widgetById,
    fitKey, synced, fitObjectsRef, canvasRef: wrapRef,
    connectors: settings.connectors,
  });

  const worldCursor = cursor ? toWorld({ clientX: cursor.x, clientY: cursor.y }) : null;
  // Over a kanban's header: a column title carries the column, the rest of the band
  // moves the kanban; the cursor tells which (ADR-244).
  let kanbanCursor: "grab" | "move" | undefined;
  if (worldCursor && !readOnly) {
    for (const [id, layout] of layouts) {
      if (!kanbanContains(layout, worldCursor) || widgetById(id)?.locked) continue;
      if (kanbanTitleAt(layout, worldCursor, measureText, settings.text.fontFamily, camera.zoom)) kanbanCursor = "grab";
      else if (worldCursor.y < layout.top + layout.headerHeight) kanbanCursor = "move";
      break;
    }
  }
  const selectedKanbanId = visibleSelection.find((id) => kanbanStates[id]);
  const selectedKanban = selectedKanbanId ? kanbanStates[selectedKanbanId] : undefined;
  const edgeSource = visibleSelection.length === 1 ? widgetById(visibleSelection[0]!) : undefined;
  const gatherPreview = useGatherPreview();
  const edgeBusy =
    choosing || gestures.dragIds.length > 0 || (edgeSource ? gestures.preview.has(edgeSource.id) : false);

  // Selection bars hide through a move, resize or turn (ADR-323).
  const { stickyBar, arrangeBar, connectorBar, imageBar, moreBar } = useFloatingBars({
    camera,
    viewport,
    settings,
    selectedIds: visibleSelection,
    readOnly,
    hidden: choosing || gestures.dragIds.length > 0 || gestures.preview.size > 0 ||
      gestures.rotationDraft !== null || gestures.dragPreview !== null,
    noteMarks,
    editingId,
    resolve: widgetById,
    palette,
  });
  const { formatSelection, clearSelection } = useEditorFormatting();
  return (
    <div className="canvas-wrap" ref={wrapRef}>
      <canvas ref={boardRef} className="layer board" />
      <canvas
        ref={overlayRef}
        className="layer overlay" tabIndex={-1}
        style={canvasCursor({ rotationHover, hoverAnchor: Boolean(hoverAnchor), kanban: kanbanCursor })}
        onPointerDown={event => { columnMenu.cancel(); onPointerDown(event); }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={event => { columnMenu.cancel(); gestures.onPointerCancel(event); }}
        onPointerLeave={() => {
          onCursor(null);
          clearHover();
        }}
        onDoubleClick={event => { columnMenu.cancel(); onDoubleClick(event); }}
        onContextMenu={(event) => {
          event.preventDefault(); gestures.dropTouch();
          const target = resolveContextTarget(event);
          const point = { x: event.clientX, y: event.clientY, world: toWorld(event) };
          rightClick(() => cellMenu.openForTarget(target, point.x, point.y) || onContextMenu(target, point));
        }}
      />
      <CanvasHud camera={camera} worldCursor={worldCursor} onFit={fit} onZoom={zoomBy} />
      {/* An empty room shows its start, not tips about objects it does not have. */}
      <CanvasHint suggestSeries={suggestSeries} allowed={hintAllowed && widgets.length > 0}
        selected={visibleSelection.map(widgetById)} camera={camera} viewport={viewport} />
      <ResizeLimitTag limit={resizeLimit} cursor={cursor} viewport={viewport} />
      <BoardSelectionBadge
        widgets={widgets}
        selectedIds={presenting || choosing ? [] : visibleSelection}
        groupNames={groupNames}
        tags={tags}
        resizeLimit={resizeLimit}
        widgetById={widgetById}
        settings={settings}
      />
      <EdgeContinueLayer
        source={edgeSource ?? null}
        frame={{ camera, viewport }}
        widgets={widgets}
        layouts={layouts}
        settings={settings}
        readOnly={Boolean(readOnly)}
        editing={Boolean(editingId)}
        busy={edgeBusy || Boolean(creationTool)}
        presenting={presenting}
        onPreview={setContinuePreview}
        onCreate={onCreateConnected}
        onConnect={(fromId, toId, sides) => {
          // The quiet "+" is the same port decision as a click on the anchor: a
          // connection it creates is selected, exactly as the port click would.
          const created = onConnect(fromId, toId, sides);
          if (created) onSelect([created]);
        }}
        connectDrag={gestures}
      />
      <PresentationLayer
        board={board} onTourVisibility={setHidden}
        widgets={widgets}
        selectedIds={selectedIds} onSelect={onSelect}
        camera={camera} viewport={viewport}
        setCamera={setCamera}
        connection={connection}
        presence={presence}
        canFacilitate={canFacilitate}
        panelOpen={presentationOpen}
        onPanelOpen={onPresentationOpen} onExport={onPresentationExport} onPresentingChange={setPresenting}
      />
      <VoteLayer
        session={voteSession}
        widgets={widgets}
        layouts={layouts}
        camera={camera}
        viewport={viewport}
        busy={voteBusy}
        offset={voteOffset}
        timerEndsAt={voteTimerEndsAt}
        meId={meId}
        labels={{
          fontFamily: settings.text.fontFamily,
          stubMax: settings.connectors.stubMax,
          stubRatio: settings.connectors.stubRatio,
        }}
        onVote={onVote}
        onWithdraw={onWithdrawVote}
        onOpen={onOpenVote}
      />
      <SocialLayer
        board={board}
        connection={connection}
        presence={presence}
        camera={camera}
        viewport={viewport}
        layouts={layouts}
        widgets={widgets}
        selectedIds={selectedIds}
        meId={meId}
        canComment={canComment}
        canManage={canManage}
        commentRequest={commentRequest}
        onSelectWidget={onSelect}
        commentsOpen={commentsOpen}
        onCommentsOpen={onCommentsOpen}
        onCommentsUnread={onCommentsUnread}
        reactionRequest={reactionRequest}
      />
      <CanvasTableLayer
        board={board}
        widgets={widgets}
        answersVisible={answersVisible}
        camera={camera}
        viewport={viewport}
        selectedIds={selectedIds}
        onNotice={onNotice}
        onSelect={onSelect}
        readOnly={Boolean(readOnly)}
        presenting={presenting}
        menu={cellMenu}
        palette={palette} fontFamily={settings.text.fontFamily}
      />
      {!presenting && !creationTool && <KanbanColumnMenus layouts={layouts} camera={camera} viewport={viewport}
        open={onContextMenu} openColumn={openColumn} resolve={widgetById} palette={palette}
        gestures={gestures} cancel={columnMenu.cancel} readOnly={readOnly} fontFamily={settings.text.fontFamily} />}
      {!presenting && !creationTool && !readOnly && !edgeBusy && !gestures.draggedCardId &&
        <KanbanAddCardLayer board={board} layouts={layouts} camera={camera} viewport={viewport} pointer={worldCursor}
          selectedIds={selectedIds} resolve={widgetById} onAdd={onAddCard} onMenu={onContextMenu} />}
      <KanbanTitleEditor board={board} layouts={layouts} camera={camera} viewport={viewport} fontFamily={settings.text.fontFamily} />
      <TableHeaderLayer
        board={board}
        widgets={widgets}
        camera={camera}
        viewport={viewport}
        readOnly={Boolean(readOnly)}
        presenting={presenting}
        onSelect={onSelect}
        drop={gestures.tableHover} refused={gestures.tableRefused} cursor={gestures.cursor}
        selectedIds={selectedIds}
        onNotice={onNotice}
        palette={palette}
      />
      {/* Pictures arrive through three doors and one owner (§9.2, §9.3). */}
      <ImageIntake
        board={board} boardRef={boardRef}
        camera={camera}
        viewport={viewport}
        widgets={widgets}
        readOnly={Boolean(readOnly)}
        onSelect={onSelect}
        onNotice={(text) => onNotice?.(text)}
      />
      <ImagePanel
        key={imageBar?.id ?? "no-image"}
        target={presenting ? null : imageBar}
        board={board} onMore={stickyActions.openMenu}
        onNotice={(text) => onNotice?.(text)}
      />
      <EditorSideTag target={presenting ? null : editorTarget} resolve={widgetById} answersVisible={answersVisible} zoom={camera.zoom} />
      <InlineEditor
        target={presenting ? null : editorTarget}
        deltaOf={deltaOf} onChange={onSetText}
        // A format shortcut is one command: every affected line in a single
        // transaction, so one press is one undo step (ADR-252 §5.3).
        onLineFormat={(id, changes) => {
          board.transact(() => {
            for (const change of changes) {
              setLineFormat(board, id, change.line, change.format, editorTarget?.side ?? "front");
            }
          });
        }}
        markdownShortcuts={settings.markdownShortcuts}
        onCreateConnected={onCreateConnected}
        onClose={() => onEdit(null)}
      />
      <StickyLayer
        // The deck sheet owns the narrow screen; no sticker sheet over its footer.
        target={presenting || presentationOpen ? null : stickyBar} actions={stickyActions} editing={Boolean(editingId)}
        formatSelection={formatSelection} clearSelection={clearSelection}
        viewport={viewport} resolve={widgetById} onSelect={onSelect}
      />
      <SectionAnswersLayer widgets={widgets} answersVisible={answersVisible} canFacilitate={canFacilitate}
        connected={connected} camera={camera} viewport={viewport} selectedIds={selectedIds} presenting={presenting} synced={synced} onGoToSection={onGoToSection} resolve={widgetById} />
      <ArrangeBar target={presenting ? null : arrangeBar} actions={arrangeActions} />
      <MoreBar target={presenting || presentationOpen ? null : moreBar} readOnly={readOnly}
        onPeek={stickyActions.peek} openMenu={stickyActions.openMenu} />
      <MultiSelectBar count={visibleSelection.length}
        blocked={readOnly || presenting || Boolean(editingId) || Boolean(creationTool)} />
      <GatherPreview
        on={gatherPreview}
        widgets={widgets}
        selectedIds={selectedIds}
        camera={camera}
        viewport={viewport}
      />
      <ShapeDraftOverlay draft={gestures.shapeDraft} camera={camera} viewport={viewport} />
      <ImageLightbox widgets={presenting ? [] : widgets} />
      <ConnectorBar
        target={presenting ? null : connectorBar}
        actions={connectorActions}
        // The label is text, so it opens in the same editor every other text uses.
        onEditLabel={() => {
          const id = connectorBar?.id;
          if (id) onEdit(id);
        }}
      />
      {!readOnly && !choosing && selectedKanbanId && selectedKanban && (
        <div className="kanban-bar">
          <Button size="compact" onClick={() => onAddColumn(selectedKanbanId)}>
            {t("inspector.addColumn")}
          </Button>
          <span className="muted">{t("canvas.widenHint")}</span>
        </div>
      )}
    </div>
  );
}
