import type { BoardDocument } from "./board";
import type { Widget } from "@remo/model";

export function childrenByParent(widgets: readonly Widget[]): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const widget of widgets) {
    if (!widget.parentId) continue;
    const siblings = children.get(widget.parentId);
    if (siblings) siblings.push(widget.id);
    else children.set(widget.parentId, [widget.id]);
  }
  return children;
}

/**
 * Widgets owned by `id`, transitively.
 *
 * Frames own their contents and a kanban owns its cards, so moving or deleting one
 * has to take its children along — in the captured templates the story map *is* a
 * stack of frames, and moving a band with its stickies is the normal gesture.
 */
export function descendants(board: BoardDocument, id: string): string[] {
  return descendantIds(childrenByParent(board.readWidgets()), id);
}

export function descendantIds(children: ReadonlyMap<string, string[]>, id: string): string[] {
  const seen = new Set<string>([id]);
  const queue = [id];
  for (let at = 0; at < queue.length; at++) {
    for (const childId of children.get(queue[at]!) ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      queue.push(childId);
    }
  }
  return queue.slice(1);
}
