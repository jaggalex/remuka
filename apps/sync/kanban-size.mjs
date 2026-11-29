import { kanbanContentHeight } from "@remo/model/kanban-sizing";

/**
 * Grow the kanban widget to its content, keeping its top edge, inside the caller's
 * transaction. Never shrinks it.
 */
export function growKanbanToFit(ydoc, kanbanId) {
  const widgets = ydoc.getMap("widgets");
  const widget = widgets.get(kanbanId);
  const kanban = ydoc.getMap("kanbans").get(kanbanId);
  if (!widget || !kanban) return;
  const swimlanes = (kanban.get("swimlanes")?.toArray?.() ?? []).map((lane) => ({ id: String(lane.get("id")) }));
  const cards = {};
  kanban.get("cards")?.forEach?.((placement, cardId) => {
    cards[cardId] = {
      columnId: String(placement.get("columnId")),
      swimlaneId: String(placement.get("swimlaneId")),
    };
  });
  const headerHeight = Number(kanban.get("headerHeight") ?? 96) || 96;
  const need = kanbanContentHeight({ swimlanes, cards, headerHeight }, (id) => widgets.get(id)?.height);
  if (Number(widget.height) >= need - 0.5) return;
  widgets.set(kanbanId, { ...widget, height: need, y: Number(widget.y) + (need - Number(widget.height)) / 2 });
  growFramesAround(ydoc, kanbanId);
}

const FRAME_GROW_MARGIN = 24;

/**
 * The same rule as `frameBoxHolding` in @remo/model (ADR-243): only the sides the child
 * crosses move, to its edge plus the margin; a frame that holds it is returned as is.
 */
export function frameBoxHolding(frame, child, margin = FRAME_GROW_MARGIN) {
  let left = frame.x - frame.width / 2;
  let right = frame.x + frame.width / 2;
  let top = frame.y - frame.height / 2;
  let bottom = frame.y + frame.height / 2;
  const childLeft = child.x - child.width / 2;
  const childRight = child.x + child.width / 2;
  const childTop = child.y - child.height / 2;
  const childBottom = child.y + child.height / 2;
  if (childLeft < left) left = childLeft - margin;
  if (childRight > right) right = childRight + margin;
  if (childTop < top) top = childTop - margin;
  if (childBottom > bottom) bottom = childBottom + margin;
  const width = right - left;
  const height = bottom - top;
  if (width === frame.width && height === frame.height) return frame;
  return { x: left + width / 2, y: top + height / 2, width, height };
}

/** Grow the free, unlocked frames around a member that grew, up the parents (ADR-243). */
export function growFramesAround(ydoc, id) {
  const widgets = ydoc.getMap("widgets");
  let child = widgets.get(id);
  const seen = new Set();
  while (child?.parentId && !seen.has(child.parentId)) {
    seen.add(child.parentId);
    const parent = widgets.get(child.parentId);
    if (!parent || parent.type !== "frame") return;
    if (parent.locked || parent.layout?.kind === "table") return;
    const box = frameBoxHolding(parent, child);
    if (box === parent) return;
    const grown = { ...parent, ...box };
    widgets.set(parent.id, grown);
    child = grown;
  }
}
