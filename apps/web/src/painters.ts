import {
  ANCHOR_GAP,
  HANDLE_GAP,
  anchorsOf,
  portsAreEdgePlus,
  placedWidget,
  placementOfCard,
  sideOfDirection,
  type ContinuePreview,
} from "./canvasGeometry";
import {
  CARD_RADIUS,
  cardDropSlot,
  connectorHandles,
  kanbanGroundOf,
  connectorPath,
  drawDragOrigin,
  setDragShadow,
  drawGuide,
  drawKanban,
  kanbanWidgetForLayout,
  drawKanbanHover,
  drawLockBadge,
  drawProposal,
  drawTable,
  drawWidget,
  isVisible,
  resolveDeckStyle,
  labelPoint,
  lockBadgeRect,
  paintOrder,
  widgetAnchor,
  roundRect,
  translateLayout,
  visibleWorldRect,
  type Camera,
  type FlipFrame,
  type KanbanLayout,
  type DeckPaint,
  type PaintTheme,
  type ProposalLayout,
  withAlpha,
} from "@remo/canvas";
import {
  bounds,
  canConnect,
  cardFillFor,
  ink,
  inkFor,
  isRotatable,
  rotatedBounds,
  scalesInBlock,
  soleSelectedGroup,
  type StickySide,
  type Widget,
} from "@remo/model";
import {
  frameCorners,
  rotationFrame,
  rotationHandle,
  ROTATE_RADIUS,
} from "./rotationGeometry";
import type { Presence } from "@remo/doc";
import { resizeMembersOf } from "./canvasGeometry";
import type { BoardSettings } from "./settings";
import { drawRemoteCursor } from "./remoteCursor";
import type { ConnectorSide } from "@remo/model";

/**
 * Size a layer's backing store to the viewport and hand back its context.
 *
 * Retina devices double the pixel count, so every layer has to be told; doing it in one
 * place keeps the two painters from disagreeing about the transform (ADR-056).
 */
export function prepareLayer(
  canvas: HTMLCanvasElement,
  viewport: { width: number; height: number },
  retainPixels = false,
): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(viewport.width * dpr);
  const height = Math.round(viewport.height * dpr);
  if (!retainPixels || canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** What the board layer needs to paint one frame (ADR-056). */
export interface BoardPaintInput {
  ctx: CanvasRenderingContext2D;
  camera: Camera;
  viewport: { width: number; height: number };
  settings: BoardSettings;
  grid: "off" | "lines" | "dots";
  widgets: Widget[];
  layouts: Map<string, KanbanLayout>;
  cardTitles: Map<string, string>;
  /** groupId → name; empty when no group is named (ADR-101). */
  groupNames: Record<string, string>;
  selectedIds: readonly string[];
  preview: ReadonlyMap<string, Partial<Widget>>;
  dragIds: readonly string[];
  dragGhostIds: readonly string[];
  draggedCardId: string | null;
  resolve: (id: string) => Widget | undefined;
  isCardOfKanban: (widget: Widget) => boolean;
  theme: PaintTheme;
  /** The deck paper, accent and slide ids (ADR-337); absent without a deck theme. */
  deck?: DeckPaint;
  /** The object under the inline editor, if any. */
  editingId?: string | null;
  /** Decoded pictures, asked only for objects that are actually painted (ADR-249). */
  image?: (widget: Widget) => ImageBitmap | null;
  imageUnavailable?: (widget: Widget) => boolean;
  /** How much a sheet is in hand now, 0…1 (ADR-265 §4.2); 0 when nothing moves. */
  hand?: (id: string) => number;
  /** The turn of a two-sided note in flight (ADR-320 §4); absent at rest. */
  flip?: (id: string) => FlipFrame | null;
  /** The side this person peeks at locally (ADR-325); absent when nothing is peeked. */
  side?: (id: string) => StickySide | null;
}

export function paintBoardLayer(input: BoardPaintInput): number {
  paintBoardGround(input);
  return paintBoardObjects(input);
}

export function paintBoardGround({ ctx, camera, viewport, settings, grid, theme }: BoardPaintInput, pad = 0): void {
  const { width, height } = viewport;
  const palette = theme.palette;
  ctx.fillStyle = palette.canvas;
  ctx.fillRect(-pad, -pad, width + 2 * pad, height + 2 * pad);

  // The grid is a view preference: it helps to line things up and must never be
  // part of the document (ADR-031). A world-fixed step keeps it stable while
  // panning; the step doubles or halves so it stays readable at any zoom.
  let worldStep = settings.grid.size;
  while (worldStep * camera.zoom < 12) worldStep *= 2;
  while (worldStep * camera.zoom > 90) worldStep /= 2;
  const step = worldStep * camera.zoom;

  if (grid !== "off") {
    const offsetX = ((-camera.x * camera.zoom + width / 2) % step + step) % step;
    const offsetY = ((-camera.y * camera.zoom + height / 2) % step + step) % step;

    // Include a dot or stroke straddling a viewport edge. The same world grid
    // must cover that pixel when it lies inside a retained raster.
    const extra = Math.ceil((pad + 2) / step);
    const startX = offsetX - extra * step;
    const startY = offsetY - extra * step;
    if (grid === "lines") {
      // A view preference drawn on the canvas, so its ink is the canvas ground's line.
      ctx.strokeStyle = withAlpha(ink(palette.canvas, "lineStrong"), 0.12);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; x < width + pad + 2; x += step) {
        const at = Math.round(x) + 0.5;
        ctx.moveTo(at, -pad);
        ctx.lineTo(at, height + pad);
      }
      for (let y = startY; y < height + pad + 2; y += step) {
        const at = Math.round(y) + 0.5;
        ctx.moveTo(-pad, at);
        ctx.lineTo(width + pad, at);
      }
      ctx.stroke();
    } else {
      ctx.fillStyle = withAlpha(ink(palette.canvas, "lineStrong"), 0.22);
      for (let x = startX; x < width + pad + 2; x += step) {
        for (let y = startY; y < height + pad + 2; y += step) {
          ctx.fillRect(Math.round(x), Math.round(y), 1.5, 1.5);
        }
      }
    }
  }
}

/** A raster may retain the culling decisions that affect its pixels as the camera moves. */
export function paintBoardObjects(input: BoardPaintInput, include?: (widget: Widget) => boolean): number {
  let count = 0;
  const { ctx, camera, viewport, widgets, layouts, cardTitles, groupNames } = input;
  const cards = new Map(widgets.filter((widget) => widget.type === "card").map((widget) => [widget.id, widget]));
  const { width, height } = viewport;
  const {
    selectedIds,
    preview,
    dragIds,
    dragGhostIds,
    draggedCardId,
    resolve: widgetById,
    isCardOfKanban,
    theme,
    editingId,
  } = input;
  const palette = theme.palette;

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  // Culling: on a large board most objects are off-screen, and they cost nothing here.
  const visible = visibleWorldRect(camera, viewport);

  // A selected group gets one box around the whole thing instead of an outline
  // on every member, which is how the source product shows a group.
  const groupId = soleSelectedGroup(widgets, selectedIds);
  const grouped = groupId ? widgets.filter((widget) => widget.groupId === groupId) : [];
  const singleNote =
    selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  const noteSelected =
    singleNote && (singleNote.type === "sticky_note" || singleNote.type === "text");

  // The object under the inline editor is not outlined as well (ADR-031): the editor's
  // own edge is its one frame. A kanban card in its editor drew both.
  const outlined = (
    grouped.length
      ? selectedIds.filter((id) => !grouped.some((widget) => widget.id === id))
      : noteSelected
        ? []
        : selectedIds
  ).filter((id) => id !== editingId);

  // Endpoints resolve through the preview, so a line stays attached to an object
  // while it is carried or resized instead of waiting for the drop.
  const resolveForDrag = widgetById;
  // The origin ghost and the lift shadow belong to the same directly held objects.
  const lifted = new Set(dragGhostIds);

  // The dragged card is painted on the overlay, following the pointer. Keeping it
  // out of the matrix is what leaves only its ghost behind.
  for (const painted of paintOrder(widgets)) {
    // One lookup for every gesture: a line being reshaped, a note being resized and
    // anything being carried are all patches in the same map (ADR-051).
    const patch = preview.get(painted.id);
    const moved = patch ? { ...painted, ...patch } : painted;
    const layout = layouts.get(painted.id);
    const widget = layout ? kanbanWidgetForLayout(moved, layout) : moved;
    if (isCardOfKanban(widget)) continue;
    if (!(include ? include(widget) : isVisible(widget, visible))) continue;
    count++;
    const dragging = dragIds.includes(widget.id);

    const castsDragShadow = lifted.has(widget.id);
    if (castsDragShadow) {
      // A lifted object carries a soft shadow, so it reads as "in hand" rather
      // than as a duplicate of what is still in place.
      ctx.save();
      setDragShadow(ctx, camera.zoom, withAlpha(palette.objectInk, 0.28));
    }
    // The deck roles (`deck-accent`, `deck-surface`) become the theme's values before
    // the ordinary painters see the widget (ADR-337).
    const paintedWidget = input.deck ? resolveDeckStyle(widget, input.deck) : widget;
    drawWidget(ctx, paintedWidget, camera.zoom, {
      selectedIds: outlined,
      resolve: resolveForDrag,
      theme,
      editingId: editingId ?? undefined,
      memberRing: outlined.length > 1,
      // A selected or carried note straightens up under its square handles (ADR-265).
      straight: dragging || selectedIds.includes(widget.id),
      hand: input.hand?.(widget.id) ?? 0,
      shadowBoost: dragging,
      flip: widget.type === "sticky_note" ? (input.flip?.(widget.id) ?? null) : null,
      side: widget.type === "sticky_note" ? (input.side?.(widget.id) ?? null) : null,
      assigneeColor: theme.assigneeColor,
      image: input.image,
      imageUnavailable: input.imageUnavailable,
      deck: input.deck,
    });
    if (widget.type === "frame" && widget.layout?.kind === "table") {
      drawTable(ctx, widget, widgets, camera.zoom, palette, theme.fontFamily, input.deck);
    }
    if (castsDragShadow) ctx.restore();

    if (layout) {
      // A dragged kanban takes its whole matrix with it: the patch on the widget is
      // the offset, so the matrix is translated by exactly the same amount.
      const dx = moved.x - painted.x;
      const dy = moved.y - painted.y;
      drawKanban(
        ctx,
        dx || dy ? translateLayout(layout, dx, dy) : layout,
        camera.zoom,
        cardTitles,
        {
          selectedIds: outlined,
          hiddenCardId: draggedCardId,
          placeholder: theme.cardPlaceholder,
          palette,
          fontFamily: theme.fontFamily,
          cards,
          cardStatus: theme.cardStatus,
          tags: theme.tags,
          assigneeColor: theme.assigneeColor,
          ground: kanbanGroundOf(widget, palette),
        },
      );
    }
  }

  // Where the lifted objects came from — the frame, not each of its children.
  for (const id of dragGhostIds) {
    // Deliberately the stored widget, not the previewed one: the ghost marks where
    // the object came from.
    const widget = widgets.find((candidate) => candidate.id === id);
    if (!widget || isCardOfKanban(widget)) continue;
    drawDragOrigin(ctx, rotatedBounds(widget), camera.zoom, 0, palette);
  }

  if (draggedCardId) {
    const placement = placementOfCard(layouts, draggedCardId);
    if (placement) {
      drawDragOrigin(
        ctx,
        {
          x: placement.x - placement.width / 2,
          y: placement.y - placement.height / 2,
          width: placement.width,
          height: placement.height,
        },
        camera.zoom,
        CARD_RADIUS,
        palette,
      );
    }
  }

  if (grouped.length) {
    const moved = grouped.map((widget) => {
      const patch = preview.get(widget.id);
      return patch ? { ...widget, ...patch } : widget;
    });
    const box = bounds(moved);
    const pad = 4 / camera.zoom;
    ctx.strokeStyle = palette.objectInk;
    ctx.lineWidth = 1.5 / camera.zoom;
    ctx.strokeRect(box.x - pad, box.y - pad, box.width + pad * 2, box.height + pad * 2);
  }

  // A named group carries a label above its union box. It is not a container: no
  // clipping, no title hit area, no geometry (ADR-101).
  const namedGroups = new Map<string, Widget[]>();
  for (const widget of widgets) {
    if (!widget.groupId || !groupNames[widget.groupId]) continue;
    const list = namedGroups.get(widget.groupId) ?? [];
    list.push(widget);
    namedGroups.set(widget.groupId, list);
  }
  if (namedGroups.size) {
    ctx.fillStyle = ink(palette.canvas, "muted");
    ctx.textBaseline = "bottom";
    ctx.font = `${12 / camera.zoom}px ${theme.fontFamily}`;
    for (const [groupId, members] of namedGroups) {
      const box = bounds(members);
      const intersects =
        box.x <= visible.x + visible.width &&
        box.x + box.width >= visible.x &&
        box.y <= visible.y + visible.height &&
        box.y + box.height >= visible.y;
      if (!intersects) continue;
      ctx.fillText(groupNames[groupId]!, box.x, box.y - 6 / camera.zoom);
    }
  }

  ctx.restore();
  return count;
}

/** What the overlay needs: chrome, cursors, the gesture in flight (ADR-056). */
export interface OverlayPaintInput {
  ctx: CanvasRenderingContext2D;
  camera: Camera;
  viewport: { width: number; height: number };
  settings: BoardSettings;
  layouts: Map<string, KanbanLayout>;
  /** Every object, so the overlay can mark every locked one (ADR-193). */
  widgets: readonly Widget[];
  /** The same predicate the board uses, so both agree on the members of a block. */
  isCardOfKanban: (widget: Widget) => boolean;
  selectedIds: readonly string[];
  preview: ReadonlyMap<string, Partial<Widget>>;
  editingId: string | null;
  hoverId: string | null;
  hoverAnchor: { id: string; side: ConnectorSide } | null;
  hoverCell: { columnId: string; swimlaneId: string } | null;
  connectDraft: {
    fromId: string;
    fromSide: ConnectorSide;
    x: number;
    y: number;
    targetId?: string;
    targetSide?: ConnectorSide;
    targetPoint?: { x: number; y: number };
  } | null;
  dragPreview: { cardId: string; x: number; y: number } | null;
  guides: Parameters<typeof drawGuide>[1][];
  marquee: { x: number; y: number; width: number; height: number } | null;
  presence: Presence[];
  resolve: (id: string) => Widget | undefined;
  theme: PaintTheme;
  /** Point the keyboard is walking over, drawn with a focus ring. */
  focusedWaypoint?: { connectorId: string; waypointId: string } | null;
  /** A plan under review (ADR-188), drawn under every other overlay mark. */
  proposal?: ProposalLayout | null;
  /** Presentation hides state marks that are not content (ADR-193). */
  presenting?: boolean;
  /** The edge "+" preview, painted until the click (ADR-195). */
  continuePreview?: ContinuePreview | null;
  /** The angle plate while the round handle is held (ADR-271, T18). */
  rotationDraft?: { angle: number; x: number; y: number } | null;
  /** Decoded pictures, for the ghost of a dragged or copied object (ADR-249). */
  image?: (widget: Widget) => ImageBitmap | null;
  imageUnavailable?: (widget: Widget) => boolean;
  /** Where to draw a peer's cursor and how opaque (ADR-265, `cursorMotion.ts`). */
  cursorAt?: (peer: Presence) => { x: number; y: number; alpha: number } | null;
  /** The agent hull's breathing opacity, 0.72…1 (ADR-265 §4.2). */
  proposalAlpha?: number;
}

export function paintOverlayLayer(input: OverlayPaintInput): void {
  const { ctx, camera, viewport, settings, layouts } = input;
  const { width, height } = viewport;
  const {
    widgets,
    selectedIds,
    preview,
    editingId,
    isCardOfKanban,
    hoverId,
    hoverAnchor,
    hoverCell,
    connectDraft,
    dragPreview,
    guides,
    marquee,
    presence,
    resolve: widgetById,
    theme,
    focusedWaypoint,
    proposal,
    presenting,
    continuePreview,
    rotationDraft,
  } = input;
  const palette = theme.palette;
  const visible = visibleWorldRect(camera, viewport);

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  if (proposal) drawProposal(ctx, proposal, camera.zoom, palette, input.proposalAlpha ?? 1, theme.fontFamily);

  // The cell tint is a card-drop affordance: while a note is being dragged or
  // resized, a highlight left over from an earlier hover would just sit on top.
  if (hoverCell && preview.size === 0) {
    for (const layout of layouts.values()) {
      drawKanbanHover(ctx, layout, hoverCell, palette);
      // While a card is carried, a line shows the place in the cell it will take: the
      // same slot the drop writes (cardDropSlot).
      const column = layout.columns.find((entry) => entry.id === hoverCell.columnId);
      if (dragPreview && column && layout.lanes.some((lane) => lane.id === hoverCell.swimlaneId)) {
        const slot = cardDropSlot(layout, hoverCell, dragPreview.y, dragPreview.cardId);
        ctx.save();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2 / camera.zoom;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(column.left + layout.padding, slot.lineY);
        ctx.lineTo(column.left + column.width - layout.padding, slot.lineY);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // A lock is state, not content: every locked object carries the mark, and the
  // overlay keeps it out of exports and presentations (ADR-193).
  if (!presenting) {
    for (const widget of widgets) {
      if (!widget.locked) continue;
      const placed = placedWidget(widget, layouts);
      if (!isVisible(placed, visible)) continue;
      drawLockBadge(
        ctx,
        lockBadgeRect(rotatedBounds(placed), camera.zoom),
        withAlpha(ink(palette.canvas, "icon"), 0.75),
      );
    }
  }

  if (continuePreview && !presenting) {
    drawContinuePreview(ctx, continuePreview, camera.zoom, theme, {
      image: input.image,
      imageUnavailable: input.imageUnavailable,
    });
  }

  // Four connector anchors on a single selection, and the link being dragged.
  const selected = selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  if (
    selected &&
    canConnect(selected) &&
    !portsAreEdgePlus(selected) &&
    !editingId &&
    preview.size === 0 &&
    hoverId === selected.id
  ) {
    for (const anchor of anchorsOf(selected, ANCHOR_GAP / camera.zoom)) {
      const active = hoverAnchor?.id === selected.id && hoverAnchor.side === anchor.side;
      const anchorInk = ink(palette.canvas, "lineStrong");
      ctx.fillStyle = active ? anchorInk : palette.panel;
      ctx.strokeStyle = anchorInk;
      ctx.lineWidth = (active ? 2.5 : 2) / camera.zoom;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, (active ? 6.5 : 5.5) / camera.zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  if (connectDraft) {
    const source = widgetById(connectDraft.fromId);
    if (source) {
      const start = widgetAnchor(source, connectDraft.fromSide);
      const end = connectDraft.targetPoint ?? { x: connectDraft.x, y: connectDraft.y };
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2 / camera.zoom;
      ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // The object being aimed at shows all four of its anchors, with the one the
    // line will take filled in.
    const target = connectDraft.targetId ? widgetById(connectDraft.targetId) : undefined;
    if (target) {
      for (const anchor of anchorsOf(target, ANCHOR_GAP / camera.zoom)) {
        const chosen = anchor.side === connectDraft.targetSide;
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, (chosen ? 6.5 : 5) / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = chosen ? palette.accent : palette.panel;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2 / camera.zoom;
        ctx.stroke();
      }
    }
  }

  if (dragPreview) {
    const card = widgetById(dragPreview.cardId);
    if (card) {
      // The card keeps its column's colour while it is carried: the fill is computed from
      // the column it is still in until the drop writes the new one (ADR-267 §2.1).
      const cardFill = card.style?.fillColor ?? cardFillFor(columnAccentOf(layouts, card.id));
      ctx.save();
      setDragShadow(ctx, camera.zoom, withAlpha(palette.objectInk, 0.3));
      // The real widget, so the card keeps its title and text while it is carried.
      drawWidget(
        ctx,
        { ...card, x: dragPreview.x, y: dragPreview.y },
        camera.zoom,
        { theme, cardFill, image: input.image, imageUnavailable: input.imageUnavailable },
      );
      ctx.restore();
    }
  }

  // Resize and rotation handles: one object or a block, on the painted frame
  // (ADR-211, ADR-271). A turned object's frame has its axes rotated with it.
  const single = selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  // The frame follows the gesture: a note being turned takes its handles with it.
  const resizeMembers = resizeMembersOf(widgets, selectedIds, isCardOfKanban).map(
    (widget) => widgetById(widget.id) ?? widget,
  );
  const frame =
    !editingId && resizeMembers.some(scalesInBlock) ? rotationFrame(resizeMembers) : null;
  if (frame) {
    // The mockup's handles: white 9 px squares with an ink edge and a 2 px radius
    // (ADR-267). Screen-sized, so they are converted to board units by the zoom.
    const size = 9 / camera.zoom;
    const radius = 2 / camera.zoom;
    for (const corner of frameCorners(frame, HANDLE_GAP / camera.zoom)) {
      roundRect(ctx, corner.x - size / 2, corner.y - size / 2, size, size, radius);
      ctx.fillStyle = palette.objectPaper;
      ctx.fill();
      ctx.strokeStyle = palette.objectInk;
      ctx.lineWidth = 1.5 / camera.zoom;
      ctx.stroke();
    }

    // The 10 px rotation circle turns with the object's lower-right corner (ADR-323).
    if (resizeMembers.some(isRotatable)) {
      const handle = rotationHandle(frame, camera.zoom);
      ctx.beginPath();
      ctx.arc(handle.point.x, handle.point.y, ROTATE_RADIUS / camera.zoom, 0, Math.PI * 2);
      ctx.fillStyle = palette.objectPaper;
      ctx.fill();
      ctx.strokeStyle = palette.objectInk;
      ctx.lineWidth = 1.5 / camera.zoom;
      ctx.stroke();
    }
  }

  // The handles that reshape a selected line: two blue dots, like the source
  // product, on the part of the route that can move (ADR-044).
  if (single && single.type === "connector" && !single.locked && !editingId) {
    const path = connectorPath(single, widgetById, {
      max: settings.connectors.stubMax,
      ratio: settings.connectors.stubRatio,
    });
    if (path) {
      for (const handle of connectorHandles(path, single)) {
        const hollow = handle.kind === "end" || handle.kind === "waypoint";
        ctx.beginPath();
        ctx.arc(handle.point.x, handle.point.y, 4.5 / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = hollow ? palette.panel : palette.accent;
        ctx.fill();
        ctx.strokeStyle = hollow ? palette.accent : palette.panel;
        ctx.lineWidth = 1.5 / camera.zoom;
        ctx.stroke();
      }

      if (focusedWaypoint?.connectorId === single.id) {
        const focused = connectorHandles(path, single).find(
          (handle) => handle.waypointId === focusedWaypoint.waypointId,
        );
        if (focused) {
          ctx.beginPath();
          ctx.arc(focused.point.x, focused.point.y, 7.5 / camera.zoom, 0, Math.PI * 2);
          ctx.strokeStyle = palette.selectionStroke;
          ctx.lineWidth = 2 / camera.zoom;
          ctx.stroke();
        }
      }

      // A label can be moved too; its handle only exists once there is a label.
      if (single.content?.trim()) {
        const at = labelPoint(path, single.labelAt);
        ctx.beginPath();
        ctx.arc(at.x, at.y, 5 / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = palette.panel;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.5 / camera.zoom;
        ctx.stroke();
      }
    }
  }

  // Alignment lines last, so nothing covers them. They span the whole viewport
  // rather than only the two boxes: an alignment is a line across the board, and a
  // segment hidden under the object being dragged would not explain anything.
  if (guides.length && settings.snapping.guides) {
    for (const guide of guides) {
      drawGuide(
        ctx,
        guide.axis === "x"
          ? { ...guide, from: visible.y, to: visible.y + visible.height }
          : { ...guide, from: visible.x, to: visible.x + visible.width },
        camera.zoom,
        palette,
      );
    }
  }

  if (rotationDraft) {
    // The angle the gesture is making: one chip, a minus sign as a person writes it.
    const text = `${Math.round(rotationDraft.angle)}°`.replace("-", "−");
    const size = 13 / camera.zoom;
    ctx.font = `600 ${size}px ${theme.fontFamily}`;
    const width = ctx.measureText(text).width + 16 / camera.zoom;
    const height = 26 / camera.zoom;
    const left = rotationDraft.x + 18 / camera.zoom;
    const top = rotationDraft.y - height - 12 / camera.zoom;
    roundRect(ctx, left, top, width, height, 8 / camera.zoom);
    ctx.fillStyle = palette.paper;
    ctx.fill();
    ctx.strokeStyle = palette.objectInk;
    ctx.lineWidth = 1.5 / camera.zoom;
    ctx.stroke();
    ctx.fillStyle = inkFor(palette.paper).color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, left + width / 2, top + height / 2);
  }

  if (marquee) {
    ctx.fillStyle = palette.selectionFill;
    ctx.strokeStyle = palette.selectionStroke;
    ctx.lineWidth = 1 / camera.zoom;
    ctx.fillRect(marquee.x, marquee.y, marquee.width, marquee.height);
    ctx.strokeRect(marquee.x, marquee.y, marquee.width, marquee.height);
  }

  for (const peer of presence) {
    if (peer.self || !peer.cursor) continue;
    // Where the cursor is drawn comes from its spring (ADR-265); without one, where it is.
    const at = input.cursorAt ? input.cursorAt(peer) : { ...peer.cursor, alpha: 1 };
    if (!at || at.alpha <= 0) continue;
    drawRemoteCursor(ctx, { ...peer, cursor: { x: at.x, y: at.y } }, camera.zoom, palette, theme.fontFamily, at.alpha);
  }

  ctx.restore();
}

/**
 * Paint the result of an edge "+" before the click (ADR-195).
 *
 * A free slot shows the dashed copy and the line that will join it; an occupied slot
 * highlights the target and the future line; a duplicate only highlights the pair and
 * leaves the action card to say "Already connected". Nothing here writes to the document.
 */
function drawContinuePreview(
  ctx: CanvasRenderingContext2D,
  preview: ContinuePreview,
  zoom: number,
  theme: PaintTheme,
  images: {
    image?: (widget: Widget) => ImageBitmap | null;
    imageUnavailable?: (widget: Widget) => boolean;
  } = {},
): void {
  const { source, direction, decision, freeCenter } = preview;
  const palette = theme.palette;
  const from = widgetAnchor(source, sideOfDirection(direction));

  ctx.save();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2 / zoom;
  ctx.setLineDash([6 / zoom, 4 / zoom]);

  if (decision.kind === "connect" || decision.kind === "duplicate") {
    const target = rotatedBounds(decision.target);
    if (decision.kind === "connect") {
      const to = widgetAnchor(decision.target, decision.endSide);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.setLineDash([4 / zoom, 4 / zoom]);
    const pad = 4 / zoom;
    ctx.strokeRect(
      target.x - pad,
      target.y - pad,
      target.width + pad * 2,
      target.height + pad * 2,
    );
  } else if (freeCenter) {
    const ghost = { ...source, x: freeCenter.x, y: freeCenter.y };
    const to = widgetAnchor(ghost, oppositeSide(sideOfDirection(direction)));
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.globalAlpha = 0.45;
    drawWidget(ctx, ghost, zoom, {
      theme,
      image: images.image,
      imageUnavailable: images.imageUnavailable,
    });
  }

  ctx.restore();
}

/** The side of the copy that faces the source. */
function oppositeSide(side: ConnectorSide): ConnectorSide {
  return side === "left" ? "right" : side === "right" ? "left" : side === "top" ? "bottom" : "top";
}

/** The accent of the column a card is in, for a card painted outside its matrix. */
function columnAccentOf(
  layouts: Map<string, KanbanLayout>,
  cardId: string,
): string | undefined {
  for (const layout of layouts.values()) {
    const placement = layout.placements.find((entry) => entry.cardId === cardId);
    if (!placement) continue;
    return layout.columns.find((entry) => entry.id === placement.columnId)?.accent;
  }
  return undefined;
}
