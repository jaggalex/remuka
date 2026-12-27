import {
  anchorSlotDecision,
  connectTargetAt,
  internalConnectors,
  placedWidget,
  unique,
} from "./canvasGeometry";
import type { NoteDirection } from "@remo/doc";
import type { GestureEnv } from "./gestureEnv";
import { setTableCellSelection } from "./tableCellSelection";
import { axisDropSlot, cardDropSlot, cellAt, facingSideOf, pickInRect, placementsInRect } from "@remo/canvas";
import type { ConnectorPatch } from "@remo/doc";

export function pointerUp(env: GestureEnv) {
  const { anchorPressRef, camera, cardPreviewRef, clearPreview, connectDraftRef, dragDeltaRef, dragRef, isCardOfKanban, layouts, marqueeRef, onAddWaypoint, onConnect, onCreateConnected, onConnectorPatch, onLimit, onMoveCard, onMoveKanbanAxis, onMoveMany, onMoveToCell, onMoveWaypoint, onReattachEnd, onResizeMany, onRotateMany, onSelect, setResizeLimit, previewLive, selectedIds, setConnectDraft, setGuides, setRotationDraft, setShapeDraft, setTableHover, setTableRefused, settings, creationTool, widgetById, widgets } = env;
  const toggle = env.togglePressRef.current;
  if (toggle) {
    dropGesture(env);
    onSelect(toggle.next);
    return;
  }
  const drag = dragRef.current;
  dragRef.current = null;

  if (drag?.mode === "place") {
    if (!env.readOnly && creationTool && creationTool.tool !== "shape") creationTool.onPlace(drag.start);
    return;
  }
  if (drag?.mode === "shape") {
    setShapeDraft(null);
    if (env.readOnly || creationTool?.tool !== "shape") return;
    // A click creates the default at the centre; a drag creates the box that was
    // previewed. Both go through the same command (ADR-271, ADR-119).
    const box =
      drag.moved && drag.rect && drag.rect.width >= 1 && drag.rect.height >= 1
        ? drag.rect
        : null;
    creationTool.onDraw(drag.kind, box, drag.start);
    return;
  }

  if (drag?.mode === "rotate") {
    setRotationDraft(null);
    clearPreview();
    // The command recomputes the same placements from the same delta and options, so
    // one gesture is one transaction and one undo step (ADR-271, T18).
    if (drag.delta !== 0) {
      onRotateMany(
        drag.members.map((widget) => widget.id),
        drag.delta,
        drag.shift ? { step: 15 } : { magnet: true },
      );
    }
    return;
  }

  if (drag?.mode === "connector") {
    const patch = previewLive.current.get(drag.id);
    clearPreview();
    if (drag.handle === "midpoint" && patch?.waypoints) {
      const added = patch.waypoints.find((point) => point.id === "__preview");
      if (added && !onAddWaypoint(drag.id, added.x, added.y, drag.segment)) onLimit();
      return;
    }
    if (drag.handle === "waypoint" && drag.waypointId && patch?.waypoints) {
      const moved = patch.waypoints.find((point) => point.id === drag.waypointId);
      if (moved) onMoveWaypoint(drag.id, drag.waypointId, moved.x, moved.y);
      return;
    }
    if (patch) onConnectorPatch(drag.id, patch as ConnectorPatch);
    return;
  }

  if (drag?.mode === "reattach") {
    const draft = connectDraftRef.current;
    connectDraftRef.current = null;
    setConnectDraft(null);
    const target = draft ? connectTargetAt(draft, layouts, widgets, isCardOfKanban, 160 / camera.zoom) : null;
    if (target && target.id !== drag.id && target.id !== drag.otherItem) {
      onReattachEnd(drag.id, drag.end, target.id, draft?.targetSide);
    }
    return;
  }

  if (drag?.mode === "connect") {
    const press = anchorPressRef.current;
    anchorPressRef.current = null;
    const draft = connectDraftRef.current;
    const direction: NoteDirection =
      drag.fromSide === "left"
        ? "left"
        : drag.fromSide === "top"
          ? "up"
          : drag.fromSide === "bottom"
            ? "down"
            : "right";
    connectDraftRef.current = null;
    setConnectDraft(null);

    // A click on a port asks "what belongs in this place?". When the slot the copy
    // would take is free, the copy is grown there; when a connectable object already
    // stands in it, the click describes the relation instead of stacking a duplicate
    // on top of it. A pair that already has a line is left alone (ADR-137).
    if (press && !press.moved) {
      if (press.select) {
        onSelect(press.select);
        return;
      }
      const source = widgetById(drag.fromId);
      if (source) {
        const decision = anchorSlotDecision(source, direction, widgets, layouts, {
          ratio: settings.notes.gapRatio,
          min: settings.notes.minGap,
        });
        if (decision.kind === "connect") {
          const created = onConnect(source.id, decision.target.id, {
            startSide: drag.fromSide,
            endSide: decision.endSide,
          });
          if (created) onSelect([created]);
          return;
        }
        if (decision.kind === "duplicate") return;
      }
      onCreateConnected(drag.fromId, direction);
      return;
    }

    const target = draft ? connectTargetAt(draft, layouts, widgets, isCardOfKanban, 160 / camera.zoom) : null;
    if (target && target.id !== drag.fromId) {
      const source = widgetById(drag.fromId);
      const placed = placedWidget(target, layouts);
      const endSide =
        draft?.targetSide ??
        (source
          ? facingSideOf(placed, { x: source.x, y: source.y })
          : facingSideOf(placed, { x: draft?.x ?? 0, y: draft?.y ?? 0 }));
      onConnect(drag.fromId, target.id, {
        startSide: drag.fromSide,
        endSide,
      });
    }
    return;
  }

  if (drag?.mode === "kanbanAxis") {
    const layout = layouts.get(drag.kanbanId);
    if (drag.moved && layout) {
      const slot = axisDropSlot(layout, drag.kind, drag.id, drag.last);
      // Dropped where it already was: nothing to write, no empty undo step.
      if (slot.index !== drag.from) onMoveKanbanAxis(drag.kanbanId, drag.kind, drag.id, slot.index);
    } else if (layout && !drag.moved && drag.kind === "column") {
      env.onColumnTitleClick({ kind: "column", kanbanId: drag.kanbanId, columnId: drag.id, index: drag.from },
        drag.start, env.worldToScreenPoint(drag.start));
    }
    setGuides([]);
  }

  if (drag?.mode === "card") {
    const layout = layouts.get(drag.kanbanId);
    const point = cardPreviewRef.current;
    const target = layout && point ? cellAt(layout, point) : null;
    if (layout && point && target) {
      // The card lands where the drop line showed: before a card, or at the end.
      const slot = cardDropSlot(layout, target, point.y, drag.cardId);
      onMoveCard(drag.kanbanId, drag.cardId, target.columnId, target.swimlaneId, slot.beforeCardId);
    }
  }

  if (drag?.mode === "resize") {
    const rects = drag.ids.flatMap((id) => {
      const widget = widgetById(id);
      if (!widget) return [];
      const patch = previewLive.current.get(id);
      return [
        {
          id,
          x: patch?.x ?? widget.x,
          y: patch?.y ?? widget.y,
          width: patch?.width ?? widget.width,
          height: patch?.height ?? widget.height,
        },
      ];
    });
    clearPreview();
    setResizeLimit(null);
    // The command skips values that did not change, so a click on a handle that never
    // moved costs no undo step without a second comparison here.
    if (rects.length) {
      onResizeMany(
        rects,
        drag.target
          ? { from: drag.origin, kx: drag.factors?.x ?? 1, ky: drag.factors?.y ?? 1 }
          : undefined,
      );
    }
    return;
  }

  if (drag?.mode === "widget") {
    if (drag.table) {
      // A cross-cell drop: membership and the landing offset are one transaction.
      onMoveToCell(
        drag.table.frameId,
        drag.table.rowId,
        drag.table.columnId,
        drag.origins.map((origin) => origin.id),
        drag.table.offset,
      );
    } else if (!drag.refused) {
      const delta = dragDeltaRef.current;
      if (delta && (Math.abs(delta.dx) > 0.5 || Math.abs(delta.dy) > 0.5)) {
        // One gesture, one transaction.
        onMoveMany(
          drag.origins.map((o) => ({ id: o.id, x: o.x + delta.dx, y: o.y + delta.dy })),
        );
      }
    }
    setTableHover(null);
    setTableRefused(false);
  }

  const marqueeRect = marqueeRef.current;
  if (drag?.mode === "marquee" && marqueeRect) {
    // A marquee drawn inside a kanban targets its cards; anywhere else targets
    // the widgets themselves (the kanban is then one object, as it is when clicked).
    const host = drag.hostId ? layouts.get(drag.hostId) : undefined;
    const touched = host
      ? placementsInRect(host, marqueeRect).map((p) => p.cardId)
      : pickInRect(widgets, marqueeRect, isCardOfKanban).map((w) => w.id);
    const picked = drag.additive ? unique([...selectedIds, ...touched]) : touched;
    // A line joins the selection only when both of its ends do (ADR-138): one end, or
    // a line merely crossing the rectangle, is not what the marquee is around. The id
    // set is resolved first, so the order the objects were picked in does not matter.
    onSelect(
      unique([
        ...picked,
        ...internalConnectors(widgets, picked, layouts).map((connector) => connector.id),
      ]),
    );
  }

  clearDragPreview(env);
}

function clearDragPreview(env: GestureEnv) {
  const { cardPreviewRef, marqueeRef, dragDeltaRef, setDragPreview, setHoverCell, setMarquee,
    clearPreview, setDragIds, setDragGhostIds, setGuides } = env;
  cardPreviewRef.current = null;
  marqueeRef.current = null;
  dragDeltaRef.current = null;
  setDragPreview(null);
  setHoverCell(null);
  setMarquee(null);
  clearPreview();
  // Releasing a pan has no object preview to clear. Preserve the board inputs
  // in that case so the next pan can still use the already painted scene.
  setDragIds((ids) => ids.length ? [] : ids);
  setDragGhostIds((ids) => ids.length ? [] : ids);
  setGuides([]);
}

/** A system cancellation only releases the pointer and discards local previews. */
export function pointerCancel(env: GestureEnv, event: React.PointerEvent<HTMLElement>) {
  const target = event.target as Element;
  if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
  dropGesture(env);
}

/**
 * Escape in the middle of a press that waits for its release to choose something: the press
 * is over, and the selection stays the one Escape leaves (ADR-372 §2). A drag goes on.
 */
export function dropWaitingClick(env: GestureEnv) {
  const press = env.anchorPressRef.current;
  if (env.togglePressRef.current || (press?.select && !press.moved)) dropGesture(env);
}

function dropGesture(env: GestureEnv) {
  env.togglePressRef.current = null;
  const drag = env.dragRef.current;
  if (!drag) return;
  env.dragRef.current = null;
  if (drag.mode === "cellRange") setTableCellSelection(drag.before);
  if (drag.mode === "connect" || drag.mode === "reattach") {
    env.anchorPressRef.current = null;
    env.connectDraftRef.current = null;
    env.setConnectDraft(null);
  }
  env.setShapeDraft(null);
  env.setRotationDraft(null);
  env.setResizeLimit(null);
  env.setTableHover(null);
  env.setTableRefused(false);
  clearDragPreview(env);
}
