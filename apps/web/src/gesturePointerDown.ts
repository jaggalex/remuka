import { ANCHOR_GAP, anchorsOf, portsAreEdgePlus, bendAxis, connectTargetAt, nearestAnchor, placedWidget, resizeMembersOf } from "./canvasGeometry";
import {
  angleAt,
  frameControlAt,
  rotationFrame,
  rotationMembers,
} from "./rotationGeometry";
import { sideFacing } from "./connectModeStore";
import { addsToSelection } from "./additivePress";
import { bodyAt, hitTolerance, isOver, labelUnder, lineUnder, middleOfSmall, portReach, type HitZone } from "./hitTolerance";
import type { GestureEnv } from "./gestureEnv";
import type { ConnectDraft } from "./gestureTypes";
import { boxOf, connectorHandles, connectorPath, facingSideOf, frameLabelAt, frameLabelFont, labelPoint, localBoxOf, pick, placementAt, resolvedEndSide, textCapFor, textHitAt, kanbanTitleAt } from "@remo/canvas";
import {
  canConnect,
  expandGroups,
  isRotatable,
  kindOf,
  minimumSizeOf,
  rotationOf,
  scalesInBlock,
} from "@remo/model";
import type { ConnectorSide } from "@remo/model";
import { capture } from "./gestureEnv";
import {
  clearTableCellSelection,
  setTableCellSelection,
  tableCellSelection,
} from "./tableCellSelection";
import { inCellRange, tableCellAtPoint } from "./tableCellPoint";
import { multiSelecting, objectIdsAt, toggled } from "./multiSelect";
import { measureText } from "./KanbanTitleEditor";

/**
 * `finger` says how a finger that landed earlier turned out (ADR-360): it lifted where it
 * was, or it moved. The moved one pans where the mouse would draw a marquee or drag nothing.
 */
export function pointerDown(
  env: GestureEnv,
  event: React.PointerEvent<HTMLElement>,
  finger?: "tap" | "drag",
) {
  const { anchorPressRef, beginWidgetDrag, camera, cardPreviewRef, connectDraftRef, connectPendingRef, connectorLabelAt, dragRef, isCardOfKanban, layouts, marqueeRef, onConnect, onSelect, onToggleCheck, readOnly, selectedIds, setConnectDraft, setConnectPending, setDragPreview, setMarquee, setRotationHover, setTableHover, setTableRefused, settings, creationTool, togglePressRef, toWorld, widgetById, widgets, worldToScreenPoint } = env;
  const world = toWorld(event);
  setRotationHover(false);
  togglePressRef.current = null;
  const adds = addsToSelection(event);
  const fingerPans = finger === "drag" && !event.shiftKey;

  // A handle only drags, so a tap beside one is meant for what lies under it: the wider zone
  // of a finger works from the moment it moves (ADR-365 §2).
  const grip = finger === "tap" ? "mouse" : event.pointerType;
  /** Whether the object under a finger keeps the press from the wider part of a zone. */
  const objectKeeps = () => {
    const under = bodyAt(env, world, selectedIds);
    return Boolean(under && middleOfSmall(under, world, camera.zoom));
  };
  /** The control's own distance for a mouse, or the finger's where no object objects. */
  const reaches = (zone: HitZone, distance: number) =>
    distance <= hitTolerance(zone, "mouse") || (distance <= hitTolerance(zone, grip) && !objectKeeps());

  function startPan() {
    dragRef.current = { mode: "pan", last: { x: event.clientX, y: event.clientY } };
    capture(event);
  }

  /** What a press on an object selects: it, its group, or the selection it belongs to. */
  function clickSelection(id: string): string[] {
    const hitIds = expandGroups(widgets, [id]);
    if (event.shiftKey) return toggled(selectedIds, hitIds);
    return selectedIds.includes(id) ? [...selectedIds] : hitIds;
  }

  /**
   * Choose `ids`, or at the release of a click with Shift, Ctrl or ⌘ add `clicked` to the
   * selection or take it out (ADR-372). `pulls`: the press may turn out to be a drag of `ids`.
   */
  function choose(ids: string[], pulls: boolean, clicked = ids) {
    if (!adds) return onSelect(ids);
    togglePressRef.current = {
      x: event.clientX,
      y: event.clientY,
      next: clicked.length ? toggled(selectedIds, clicked) : [...selectedIds],
      drag: pulls ? ids : null,
    };
    // The release has to come back here from anywhere, or the answer would wait for the next one.
    capture(event);
  }

  function hitAtPoint() {
    const labelFrame = frameLabelAt(widgets, world, {
      measureText: (text) => ({ width: measureText(text, frameLabelFont(settings.text.fontFamily)) }),
    });
    const hit = pick(widgets, world, isCardOfKanban) ?? labelFrame;
    return { hit, target: lineUnder(env, world, event.pointerType, hit) ?? hit };
  }

  /**
   * The object a click here is about, whatever control of the selection lies over it. The
   * section or the kanban around that control is only the ground it stands on.
   */
  function clickedIds(): string[] {
    const { target } = hitAtPoint();
    if (target?.type === "connector") return [target.id];
    const body = bodyAt(env, world, selectedIds);
    if (!body || body.type === "frame" || body.type === "kanban") return [];
    return isCardOfKanban(body) ? [body.id] : expandGroups(widgets, [body.id]);
  }

  // Choosing several objects: a tap adds or removes one, a drag carries the chosen ones and
  // anywhere else moves the board (ADR-364 §4).
  if (finger && multiSelecting()) {
    if (finger === "tap") {
      onSelect(toggled(selectedIds, objectIdsAt(env, event)));
      return;
    }
    const { target } = hitAtPoint();
    if (readOnly || !target || !selectedIds.includes(target.id)) return startPan();
    beginWidgetDrag(selectedIds, world);
    capture(event);
    return;
  }

  // The armed shape tool owns the canvas: a press starts a draw, and the release
  // either commits the box or, if the pointer never travelled, the default shape
  // (ADR-271). Alt is "from the centre" here, not panning.
  if (!readOnly && creationTool && event.button === 0) {
    const target = creationTool.series ? hitAtPoint().target : null;
    if (target) {
      const layout = layouts.get(target.id);
      const card = layout && placementAt(layout, world);
      creationTool.cancel();
      onSelect([card?.cardId ?? target.id]);
      return;
    }
    if (creationTool.tool !== "shape") {
      dragRef.current = { mode: "place", start: world };
      capture(event);
      return;
    }
    dragRef.current = {
      mode: "shape",
      kind: creationTool.kind,
      start: world,
      startScreen: { x: event.clientX, y: event.clientY },
      moved: false,
    };
    capture(event);
    return;
  }

  // A resize handle is a UI affordance of the selection, so it is tried before the
  // objects and before panning: Alt over a handle resizes around the centre (ADR-212),
  // while Alt anywhere else still pans. One object or a block — the handle sits on the
  // union box and the gesture scales every member that can scale (ADR-211).
  const resizeMembers = resizeMembersOf(widgets, selectedIds, isCardOfKanban);
  const resizeFrame =
    !readOnly && event.button === 0 && resizeMembers.some(scalesInBlock)
      ? rotationFrame(resizeMembers)
      : null;
  // A tap has nothing to do with a handle, so where one lies over another object the tap
  // is for that object.
  const covers = finger === "tap" && bodyAt(env, world, selectedIds);
  const chooses = Boolean(covers && !selectedIds.includes(covers.id));
  const nearest = resizeFrame && !chooses && frameControlAt(resizeFrame, world, camera.zoom, resizeMembers.some(isRotatable));
  const control = nearest && reaches(nearest.zone, nearest.distance) ? nearest.control : null;
  // The round handle outside the lower-right corner starts a rotation (ADR-323).
  if (resizeFrame && control === "rotate") {
    const turnableMembers = rotationMembers(resizeMembers, widgets);
    if (turnableMembers.length) {
      dragRef.current = {
        mode: "rotate",
        members: turnableMembers,
        centre: resizeFrame.centre,
        start: angleAt(resizeFrame.centre, world),
        delta: 0,
        shift: event.shiftKey,
      };
      capture(event);
      return;
    }
  }
  if (resizeFrame && control && control !== "rotate") {
    dragRef.current = {
      mode: "resize",
      id: resizeMembers[0]!.id,
      ids: resizeMembers.map((widget) => widget.id),
      corner: control,
      origin: resizeFrame.box,
      // A single turned object keeps the corner opposite the handle in its own axes
      // (ADR-271, T18); a block still scales in board axes.
      ...(resizeMembers.length === 1 && rotationOf(resizeMembers[0]!) !== 0
        ? { turned: resizeMembers[0]! }
        : {}),
      // A single picture keeps its shape whatever the modifiers say (ADR-249).
      aspectLocked:
        resizeMembers.length === 1 && kindOf(resizeMembers[0]!.type).aspectLocked === true,
      // Captured once: during the drag every move scales the original boxes, never
      // the preview it just painted.
      members: resizeMembers.map((widget) => ({
        id: widget.id,
        box: boxOf(widget),
        scalable: scalesInBlock(widget),
        min: minimumSizeOf(widget.type),
      })),
    };
    capture(event);
    return;
  }

  setTableHover(null);
  setTableRefused(false);
  const panRequested = event.button === 1 || event.button === 2 || event.altKey;

  if (panRequested) return startPan();

  // A click on a table cell selects the cell once its section is selected (click-click,
  // ADR-204). An object inside the cell keeps its own selection; a click outside clears
  // the cell so the two selections never compete.
  if (!readOnly && event.button === 0) {
    const hit = tableCellAtPoint(world, widgets);
    const current = tableCellSelection();
    const frameSelected =
      hit && selectedIds.length === 1 && selectedIds[0] === hit.frame.id;
    if (hit?.cell && frameSelected) {
      const under = pick(widgets, world, isCardOfKanban);
      const empty = !under || under.id === hit.frame.id;
      if (empty) {
        if (fingerPans) {
          // The finger that lands on a chosen cell stretches the range; on any other cell it
          // moves the board, as it does everywhere (ADR-364 §3, amends ADR-360).
          if (!current || !inCellRange(hit.frame, current, hit.cell)) return startPan();
          dragRef.current = { mode: "cellRange", before: current };
          capture(event);
          return;
        }
        event.preventDefault();
        const anchor =
          event.shiftKey && current?.frameId === hit.frame.id
            ? current.anchor
            : hit.cell;
        setTableCellSelection({ frameId: hit.frame.id, anchor, focus: hit.cell });
        dragRef.current = {
          mode: "cellPress",
          start: world,
          startScreen: { x: event.clientX, y: event.clientY },
          additive: event.shiftKey,
        };
        capture(event);
        return;
      }
    }
    if (current && !fingerPans && (!hit?.cell || !frameSelected)) clearTableCellSelection();
  }

  // A pending click-connect: the next click either lands on a target or cancels.
  const pending = connectPendingRef.current;
  if (pending) {
    const target = connectTargetAt(world, layouts, widgets, isCardOfKanban, 160 / camera.zoom);
    connectPendingRef.current = null;
    setConnectPending(false);
    connectDraftRef.current = null;
    setConnectDraft(null);
    if (target && target.id !== pending.fromId) {
      const snapped = nearestAnchor(placedWidget(target, layouts), world);
      onConnect(pending.fromId, target.id, {
        startSide: pending.fromSide ?? sideFacing(widgetById(pending.fromId), snapped),
        endSide: snapped.side,
      });
    }
    return;
  }

  // What is under the cursor decides how the gesture is interpreted. The widget
  // that is painted on top wins, so an object dropped over a kanban stays
  // selectable (the kanban is only reached where nothing else covers it).
  // A frame's label is above its box, so it is hit-tested as a part of the frame: the
  // plate is the frame's handle (ADR-267).
  const { hit, target } = hitAtPoint();

  // A label that shows is grabbed directly, selected line or not.
  const labelOwner = labelUnder(env, world, hit);
  if (labelOwner) {
    choose([labelOwner.id], !labelOwner.locked);
    if (!labelOwner.locked) {
      const path = connectorPath(labelOwner, widgetById, {
        max: settings.connectors.stubMax,
        ratio: settings.connectors.stubRatio,
      });
      if (path) {
        dragRef.current = {
          mode: "connector",
          id: labelOwner.id,
          handle: "label",
          origin: labelOwner,
          path,
        };
        capture(event);
        return;
      }
    }
    return;
  }

  // The handles of a selected line sit on the line itself, so they are tried
  // before anything else that would claim the press (ADR-044).
  const soleLine = selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  if (!readOnly && soleLine && soleLine.type === "connector" && !soleLine.locked) {
    const path = connectorPath(soleLine, widgetById, {
      max: settings.connectors.stubMax,
      ratio: settings.connectors.stubRatio,
    });
    if (path) {
      const away = (point: { x: number; y: number }) => {
        const screen = worldToScreenPoint(point);
        return Math.hypot(screen.x - event.clientX, screen.y - event.clientY);
      };
      const exact = hitTolerance("lineHandle", "mouse");
      const labelReach = hitTolerance("label", grip);
      // A label hides the handle it stands on, the bend in the middle of the line as a rule:
      // beside the label a finger means the label it sees. A mouse keeps both.
      const handles = connectorHandles(path, soleLine)
        .filter((handle) => !labelReach || !connectorLabelAt(handle.point, 0, soleLine.id));
      // A label under another object is out of sight, and the press is for that object.
      const labelShows = isOver(soleLine, hit);
      const labelAway = labelShows && soleLine.content?.trim() ? away(labelPoint(path, soleLine.labelAt)) : Infinity;
      // Under the pointer the order decides; in the wider zone of a finger, the distance.
      let grabbed = handles.filter((handle) => away(handle.point) <= exact);
      let grabsLabel = labelAway <= exact;
      if (!grabsLabel && !grabbed.length) {
        const [closest] = [...handles].sort((a, b) => away(a.point) - away(b.point));
        const distance = closest ? away(closest.point) : Infinity;
        // From the edge of the label, not from its middle: a long one is reached at its ends.
        const labelled = labelShows && connectorLabelAt(world, Math.min(labelReach, distance) / camera.zoom, soleLine.id);
        if (labelled) grabsLabel = !objectKeeps();
        else if (closest && reaches("lineHandle", distance)) grabbed = [closest];
      }

      // With Shift, Ctrl or ⌘ a click on a handle is about what lies there; a drag still pulls it.
      const about = adds && (grabsLabel || grabbed.length) ? clickedIds() : [];
      const clicked = about.length ? about : [soleLine.id];
      if (grabsLabel) {
        if (adds) choose([soleLine.id], true, clicked);
        dragRef.current = {
          mode: "connector",
          id: soleLine.id,
          handle: "label",
          origin: soleLine,
          path,
        };
        capture(event);
        return;
      }

      for (const handle of grabbed) {
        if (handle.kind === "end") {
          const end = handle.index === 0 ? "start" : "end";
          const other = end === "start" ? soleLine.end : soleLine.start;
          const otherWidget = other?.item ? widgetById(other.item) : undefined;
          if (!other || !otherWidget) continue;
          const otherBox = boxOf(otherWidget);
          const otherSide = resolvedEndSide(
            other,
            rotationOf(otherWidget) === 0 ? otherBox : localBoxOf(otherWidget),
            facingSideOf(otherWidget, { x: soleLine.x, y: soleLine.y }),
          );
          dragRef.current = {
            mode: "reattach",
            id: soleLine.id,
            end,
            otherItem: other.item,
            otherSide,
          };
          const draft: ConnectDraft = {
            fromId: other.item,
            fromSide: otherSide,
            x: soleLine.x,
            y: soleLine.y,
          };
          connectDraftRef.current = draft;
          setConnectDraft(draft);
          choose([soleLine.id], true, clicked);
          capture(event);
          return;
        }
        dragRef.current = {
          mode: "connector",
          id: soleLine.id,
          handle: handle.kind,
          origin: soleLine,
          path,
          ...bendAxis(soleLine, path, {
            max: settings.connectors.stubMax,
            ratio: settings.connectors.stubRatio,
          }),
          at: handle.point,
          ...(handle.alternate ? { alternate: handle.alternate } : {}),
          ...(handle.waypointId ? { waypointId: handle.waypointId } : {}),
          ...(handle.kind === "midpoint" ? { segment: handle.index } : {}),
        };
        // The handle is on the line: selecting the line here keeps its bar open.
        choose([soleLine.id], true, clicked);
        capture(event);
        return;
      }
    }
  }

  // The connector anchor of the current selection wins over everything: it is a UI
  // affordance sitting on the object's edge.
  const anchorSource = selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  if (
    !readOnly &&
    anchorSource &&
    canConnect(anchorSource) &&
    !anchorSource.locked &&
    !portsAreEdgePlus(anchorSource)
  ) {
    let nearest: { side: ConnectorSide; distance: number } | null = null;
    // Next to another object only the dot itself is the port, or the invisible ring around
    // it would take the presses meant for that object (ADR-365 §4).
    const under = bodyAt(env, world, selectedIds);
    const neighbour = under && under.id !== anchorSource.id ? under : null;
    const reach = portReach(under?.id, anchorSource.id, event.pointerType, finger === "tap");
    for (const anchor of anchorsOf(anchorSource, ANCHOR_GAP / camera.zoom)) {
      const screen = worldToScreenPoint({ x: anchor.x, y: anchor.y });
      const distance = Math.hypot(screen.x - event.clientX, screen.y - event.clientY);
      if (distance <= reach && (!nearest || distance < nearest.distance)) {
        nearest = { side: anchor.side, distance };
      }
    }
    if (nearest) {
      const clicked = adds ? clickedIds() : [];
      const select = clicked.length ? toggled(selectedIds, clicked) : neighbour && clickSelection(neighbour.id);
      anchorPressRef.current = {
        fromId: anchorSource.id,
        side: nearest.side,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        ...(select ? { select } : {}),
      };
      dragRef.current = {
        mode: "connect",
        fromId: anchorSource.id,
        fromSide: nearest.side,
      };
      connectDraftRef.current = {
        fromId: anchorSource.id,
        fromSide: nearest.side,
        x: world.x,
        y: world.y,
      };
      setConnectDraft(connectDraftRef.current);
      capture(event);
      return;
    }
  }

  // ⌘/Ctrl+click on a link opens it; a plain click still selects the object (§8). The
  // address has already passed the document's scheme gate, so only http(s) and mailto
  // can reach `window.open`.
  if (event.button === 0 && (event.metaKey || event.ctrlKey) && hit) {
    const text = textHitAt(hit, world, {
      family: settings.text.fontFamily,
      cap: textCapFor(hit, settings.notes.fontCap),
    });
    if (text?.kind === "link") {
      event.preventDefault();
      window.open(text.href, "_blank", "noopener,noreferrer");
      return;
    }
  }

  // A checkbox in block text is a control of the object, not a part of its body: a plain
  // click toggles it instead of starting a drag (ADR-252 §8). Everywhere else on the
  // object the ordinary behaviour stays.
  if (!readOnly && finger !== "drag" && event.button === 0 && hit && !event.metaKey && !event.ctrlKey) {
    const text = textHitAt(hit, world, {
      family: settings.text.fontFamily,
      cap: textCapFor(hit, settings.notes.fontCap),
    });
    if (text?.kind === "checkbox" && !hit.locked) {
      event.preventDefault();
      onToggleCheck(hit.id, text.line);
      return;
    }
  }

  // Connectors are picked by their line, not by their box, and only where nothing
  // painted above them covers the point (rank 3: above shapes and kanbans, below
  // notes, cards and text). Without this a connector could be created but never
  // selected — and so never deleted.


  if (fingerPans && (readOnly || !target || target.type === "connector")) return startPan();

  if (target?.type === "connector") {
    choose([target.id], false);
    // Nothing to drag: the line's geometry is derived from its two endpoints.
    beginWidgetDrag([], world);
    capture(event);
    return;
  }

  if (readOnly) {
    const layout = hit && layouts.get(hit.id);
    const card = layout ? placementAt(layout, world) : null;
    choose(card ? [card.cardId] : hit ? expandGroups(widgets, [hit.id]) : [], false);
    return;
  }
  if (hit && layouts.has(hit.id)) {
    const layout = layouts.get(hit.id)!;
    const placement = placementAt(layout, world);

    if (placement) {
      choose([placement.cardId], true);
      dragRef.current = {
        mode: "card",
        kanbanId: hit.id,
        cardId: placement.cardId,
        offset: { x: world.x - placement.x, y: world.y - placement.y },
      };
      setDragPreview({ cardId: placement.cardId, x: world.x, y: world.y });
      cardPreviewRef.current = { cardId: placement.cardId, x: world.x, y: world.y };
      capture(event);
      return;
    }

    // A column's or lane's title carries that column or lane (ADR-244); the rest of
    // the header band still moves the kanban. A press that does not move is a click.
    const title = hit.locked ? null : kanbanTitleAt(layout, world, measureText, settings.text.fontFamily, camera.zoom);
    if (title) {
      choose(expandGroups(widgets, [hit.id]), true);
      dragRef.current = {
        mode: "kanbanAxis",
        kanbanId: hit.id,
        kind: title.kind,
        id: title.id,
        from: title.index,
        start: world,
        last: world,
        moved: false,
      };
      capture(event);
      return;
    }

    if (world.y < layout.top + layout.headerHeight) {
      // The header band is the board's own handle (drag the kanban widget). A
      // grouped kanban drags its whole group, like any other member.
      const selection = expandGroups(widgets, [hit.id]);
      choose(selection, true);
      beginWidgetDrag(selection, world);
      capture(event);
      return;
    }

    if (fingerPans) return startPan();
    if (!adds) onSelect([]);
    dragRef.current = { mode: "marquee", start: world, additive: adds, hostId: hit.id };
    marqueeRef.current = { x: world.x, y: world.y, width: 0, height: 0 };
    setMarquee(marqueeRef.current);
    capture(event);
    return;
  }

  if (hit) {
    const selection = clickSelection(hit.id);
    // Ctrl and ⌘ also turn the magnet off, so with them only the release tells a click.
    if (event.shiftKey) onSelect(selection);
    else choose(selection, true, expandGroups(widgets, [hit.id]));
    beginWidgetDrag(selection, world);
    capture(event);
    return;
  }

  if (!adds) onSelect([]);
  dragRef.current = { mode: "marquee", start: world, additive: adds };
  marqueeRef.current = { x: world.x, y: world.y, width: 0, height: 0 };
  setMarquee(marqueeRef.current);
  capture(event);
}
