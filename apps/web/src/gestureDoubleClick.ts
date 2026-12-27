import { isEditable } from "./editable";
import type { GestureEnv } from "./gestureEnv";
import { cellAt, connectorHandles, connectorPath, frameLabelAt, frameLabelFont, kanbanContains, pick, placementAt, kanbanTitleAt } from "@remo/canvas";
import { expandGroups } from "@remo/model";
import { hitTolerance, lastPointer, lineAt } from "./hitTolerance";
import { openKanbanTitleEdit } from "./kanbanTitleEditStore";
import { measureText } from "./KanbanTitleEditor";
import { openFrameLabelEdit } from "./frameLabelEditStore";
import { openImageViewer } from "./imageViewer";
import { markHintDone } from "./hints";
import { multiSelecting } from "./multiSelect";

/**
   * Double-click edits what is under the cursor.
   *
   * Same rule as picking: the widget painted on top wins. A sticky dropped over a
   * kanban must open its text, not create a card in the cell beneath it — and a
   * double-click on a card inside the kanban still goes through the matrix, because
   * cards are not pickable as widgets.
   */
export function doubleClick(env: GestureEnv, event: React.MouseEvent<HTMLElement>) {
  const { camera, settings, widgets, layouts, selectedIds, isCardOfKanban, toWorld, worldToScreenPoint, onSelect, onAddCard, onDeleteWaypoint, onEdit, onLockedEdit, readOnly, widgetById } = env;
  // Two quick taps are two choices here (ADR-364 §4).
  if (multiSelecting()) return;
  const world = toWorld(event);
  const hit = pick(widgets, world, isCardOfKanban);
  const labelFrame = hit
    ? null
    : frameLabelAt(widgets, world, {
        measureText: (text) => ({ width: measureText(text, frameLabelFont(settings.text.fontFamily)) }),
      });
  if (labelFrame) {
    onSelect(expandGroups(widgets, [labelFrame.id]));
    // The field is SectionTitleLayer's: one "Rename section", opened from the canvas.
    if (readOnly) return;
    if (labelFrame.locked) onLockedEdit(labelFrame.id);
    else openFrameLabelEdit(labelFrame.id);
    return;
  }

  // A picture opens in the viewer, and a reader may look at it: viewing a file is not a
  // write, so this answer comes before the read-only gate (`spec/images.md` §9.7).
  if (hit?.type === "image") {
    onSelect([hit.id]);
    openImageViewer(hit.id);
    return;
  }

  if (readOnly) return;
  if (hit && layouts.has(hit.id)) {
    const layout = layouts.get(hit.id)!;
    const placement = placementAt(layout, world);
    // Two clicks with Shift, Ctrl or ⌘ cancel each other out, so the choice is made here (ADR-372).
    if (placement) {
      onSelect([placement.cardId]);
      if (widgetById(placement.cardId)?.locked) onLockedEdit(placement.cardId);
      else onEdit(placement.cardId);
      return;
    }
    const title = hit.locked ? null : kanbanTitleAt(layout, world, measureText, settings.text.fontFamily, camera.zoom);
    const inHeader = world.y < layout.top + layout.headerHeight;
    if (title || inHeader) onSelect(expandGroups(widgets, [hit.id]));
    // A locked kanban takes no new title and no new card (ADR-107).
    if (hit.locked) {
      onLockedEdit(hit.id);
      return;
    }
    // A column's or a lane's title opens its field on the kanban (ADR-244).
    if (title) {
      openKanbanTitleEdit({ kanbanId: hit.id, kind: title.kind, id: title.id });
      return;
    }
    if (inHeader) return;
    const cell = cellAt(layout, world);
    if (cell) onAddCard(hit.id, cell.columnId, cell.swimlaneId);
    return;
  }

  // ADR-077: double-click on a rigid point deletes it and merges the segments.
  const soleLineForPoint = selectedIds.length === 1 ? widgetById(selectedIds[0]!) : undefined;
  if (soleLineForPoint?.type === "connector" && !soleLineForPoint.locked) {
    const path = connectorPath(soleLineForPoint, widgetById, {
      max: settings.connectors.stubMax,
      ratio: settings.connectors.stubRatio,
    });
    if (path) {
      for (const handle of connectorHandles(path, soleLineForPoint)) {
        if (handle.kind !== "waypoint" || !handle.waypointId) continue;
        const screen = worldToScreenPoint(handle.point);
        if (Math.hypot(screen.x - event.clientX, screen.y - event.clientY) <= hitTolerance("lineHandle", lastPointer())) {
          onDeleteWaypoint(soleLineForPoint.id, handle.waypointId);
          return;
        }
      }
    }
  }

  const line = lineAt(env, world, camera.zoom, lastPointer(), hit, {
    max: settings.connectors.stubMax,
    ratio: settings.connectors.stubRatio,
  });
  if (line) {
    onSelect([line.id]);
    if (isEditable(line)) {
      markHintDone("canvas.doubleClickEdit");
      onEdit(line.id);
    } else onLockedEdit(line.id);
    return;
  }

  // Double-click enters a group: the member alone becomes the selection, so it can
  // be restyled, layered or edited without taking the group apart (ADR-047).
  if (hit && hit.groupId) {
    onSelect([hit.id]);
    if (isEditable(hit)) {
      markHintDone("canvas.doubleClickEdit");
      onEdit(hit.id, hit.side);
    } else if (hit.locked) onLockedEdit(hit.id);
    return;
  }

  if (hit && isEditable(hit)) {
    onSelect(expandGroups(widgets, [hit.id]));
    markHintDone("canvas.doubleClickEdit");
    onEdit(hit.id, hit.side);
    return;
  }

  // An object with no text here — locked, a timer, a stamp — is still an object: the double
  // click selects it, says why a lock stops it, and never falls through to the canvas
  // (ADR-367). A section is a place, so a double click inside it goes on to add a sticker.
  if (hit && hit.type !== "frame") {
    onSelect(expandGroups(widgets, [hit.id]));
    if (hit.locked) onLockedEdit(hit.id);
    return;
  }

  // Nothing on top: a double-click inside a kanban body still adds a card.
  for (const [kanbanId, layout] of layouts) {
    if (!kanbanContains(layout, world)) continue;
    if (world.y < layout.top + layout.headerHeight) return;
    const cell = cellAt(layout, world);
    if (cell) onAddCard(kanbanId, cell.columnId, cell.swimlaneId);
    return;
  }

  // Nothing on top and no armed tool: a double-click on empty canvas adds a sticker in
  // any room, not only in an empty one (ADR-327). The frame under the point takes it by
  // the membership rule, and an empty sticker is dropped when its editor closes.
  if (!env.creationTool) env.onCreateSticker(world);
}
