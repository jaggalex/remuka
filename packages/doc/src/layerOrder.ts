import { kindOf, layerKey, paintOrder, type Widget } from "@remo/model";
import type { BoardDocument } from "./board";
import { ADOPTABLE } from "./widgets";

/**
 * The layer commands (ADR-039, ADR-378).
 *
 * The plan is a pure question — "what would the order be?" — asked twice: by the surfaces,
 * to know whether a step has anything to pass, and by the command that writes it.
 */

/** Where a layer command sends the selection. */
export type LayerMove = "front" | "forward" | "backward" | "back";

/** Whether two objects cover each other on the board. The canvas knows the real outlines. */
export type LayerOverlap = (a: Widget, b: Widget) => boolean;

export interface LayerPlan {
  /** Every layered object, furthest back first. */
  order: Widget[];
  /** The objects that change place; everything else keeps its key where it can. */
  moved: ReadonlySet<string>;
}

/** The box of `inner` lies wholly inside `outer`, as a section holds a section (ADR-242). */
function holds(outer: Widget, inner: Widget): boolean {
  return (
    Math.abs(inner.x - outer.x) <= (outer.width - inner.width) / 2 &&
    Math.abs(inner.y - outer.y) <= (outer.height - inner.height) / 2
  );
}

/**
 * The containers each object stands in, nearest first.
 *
 * A stored parent answers for most. A kanban, a timer or an older section never gets one
 * from a drop, so it stands in the smallest section that holds it whole and is already
 * painted under it. A line stands where both of its objects do. A loop in bad data ends the
 * walk.
 */
function containersOf(widgets: readonly Widget[], list: readonly Widget[]): Map<string, readonly string[]> {
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const at = new Map(list.map((widget, index) => [widget.id, index]));
  const frames = list.filter((widget) => widget.type === "frame");

  const homeOf = (widget: Widget): string | null => {
    if (widget.parentId && byId.has(widget.parentId)) return widget.parentId;
    if (widget.type === "card" || widget.type === "connector" || ADOPTABLE.has(widget.type)) return null;
    let best: Widget | null = null;
    for (const frame of frames) {
      if (frame.id === widget.id || at.get(frame.id)! > (at.get(widget.id) ?? -1) || !holds(frame, widget)) continue;
      if (!best || frame.width * frame.height < best.width * best.height) best = frame;
    }
    return best?.id ?? null;
  };

  const chains = new Map<string, readonly string[]>();
  const chainOf = (id: string): readonly string[] => {
    const known = chains.get(id);
    if (known) return known;
    const chain: string[] = [];
    const seen = new Set([id]);
    let current = byId.get(id);
    for (;;) {
      const home = current ? homeOf(current) : null;
      if (!home) break;
      if (home === id) {
        chain.length = 0;
        break;
      }
      if (seen.has(home)) break;
      seen.add(home);
      chain.push(home);
      current = byId.get(home);
    }
    chains.set(id, chain);
    return chain;
  };

  const result = new Map<string, readonly string[]>();
  for (const widget of widgets) {
    if (widget.type !== "connector") {
      result.set(widget.id, chainOf(widget.id));
      continue;
    }
    const from = widget.start?.item ? chainOf(widget.start.item) : [];
    const to = new Set(widget.end?.item ? chainOf(widget.end.item) : []);
    result.set(widget.id, from.filter((id) => to.has(id)));
  }
  return result;
}

/** The same objects in the same order, except that nothing precedes a container it stands in. */
function settle(items: readonly Widget[], containers: ReadonlyMap<string, readonly string[]>): Widget[] {
  const pending = new Set(items.map((widget) => widget.id));
  const waiting = new Map<string, Widget[]>();
  const out: Widget[] = [];
  const place = (widget: Widget): void => {
    const blocker = containers.get(widget.id)?.find((id) => id !== widget.id && pending.has(id));
    if (blocker) {
      waiting.set(blocker, [...(waiting.get(blocker) ?? []), widget]);
      return;
    }
    pending.delete(widget.id);
    out.push(widget);
    const freed = waiting.get(widget.id) ?? [];
    waiting.delete(widget.id);
    freed.forEach(place);
  };
  items.forEach(place);
  return out;
}

/**
 * The order after the command, or null when there is nothing to change.
 *
 * - `front` and `back` move the selection as a block and keep its inner order. `back` stops
 *   right above the plate of the section or kanban an object stands in.
 * - `forward` and `backward` take the whole selection past one object: the nearest that
 *   overlaps it on that side. `backward` never passes that plate either.
 * - A container that goes up takes its contents and their lines along, because its plate
 *   would hide them. Going down hides nothing, so only the chosen objects move.
 * - Cards keep out of this: their place in the matrix is not a layer.
 */
export function planLayers(
  widgets: readonly Widget[],
  ids: readonly string[],
  move: LayerMove,
  overlaps: LayerOverlap,
): LayerPlan | null {
  const list = paintOrder(widgets.filter((widget) => kindOf(widget.type).layered));
  const chosen = new Set(ids);
  const selected = list.filter((widget) => chosen.has(widget.id));
  if (!selected.length) return null;

  const at = new Map(list.map((widget, index) => [widget.id, index]));
  const containers = containersOf(widgets, list);
  const homes = (widget: Widget) => containers.get(widget.id) ?? [];

  const plan = (order: Widget[], relocated: readonly Widget[]): LayerPlan | null =>
    order.every((widget, index) => widget === list[index])
      ? null
      : { order, moved: new Set(relocated.map((widget) => widget.id)) };

  if (move === "front" || move === "forward") {
    // Cards count too: they have no layer, but a line can end on one.
    const inside = new Set(widgets.filter((widget) => homes(widget).some((id) => chosen.has(id))).map((widget) => widget.id));
    const rises = (widget: Widget) =>
      chosen.has(widget.id) ||
      inside.has(widget.id) ||
      (widget.type === "connector" && [widget.start?.item, widget.end?.item].some((id) => id && inside.has(id)));

    let limit = list.length - 1;
    if (move === "forward") {
      const lowest = at.get(selected[0]!.id)!;
      limit = list.findIndex(
        (other, index) =>
          index > lowest &&
          !rises(other) &&
          selected.some((widget) => at.get(widget.id)! < index && overlaps(widget, other)),
      );
      if (limit < 0) return null;
    }
    const below = list.slice(0, limit + 1);
    const moving = below.filter(rises);
    return plan(
      [...below.filter((widget) => !rises(widget)), ...settle(moving, containers), ...list.slice(limit + 1)],
      moving,
    );
  }

  if (move === "back") {
    const rest = list.filter((widget) => !chosen.has(widget.id));
    const groups = new Map<string | null, Widget[]>();
    for (const widget of selected) {
      // The highest plate that stays: an object above it is above every plate under it.
      let floor: string | null = null;
      for (const id of homes(widget)) {
        if (chosen.has(id) || !at.has(id)) continue;
        if (floor === null || at.get(id)! > at.get(floor)!) floor = id;
      }
      groups.set(floor, [...(groups.get(floor) ?? []), widget]);
    }
    const group = (key: string | null) => settle(groups.get(key) ?? [], containers);
    return plan([...group(null), ...rest.flatMap((widget) => [widget, ...group(widget.id)])], selected);
  }

  // An object goes under `index` unless one of its plates would then cover it.
  const sinks = (widget: Widget, index: number) =>
    at.get(widget.id)! > index &&
    homes(widget).every((id) => !at.has(id) || at.get(id)! < index || (at.get(id)! > index && chosen.has(id)));
  for (let index = at.get(selected.at(-1)!.id)! - 1; index >= 0; index -= 1) {
    const other = list[index]!;
    if (chosen.has(other.id)) continue;
    if (!selected.some((widget) => sinks(widget, index) && overlaps(widget, other))) continue;
    const moving = selected.filter((widget) => sinks(widget, index));
    const gone = new Set(moving.map((widget) => widget.id));
    const rest = list.filter((widget) => !gone.has(widget.id));
    const target = rest.indexOf(other);
    return plan([...rest.slice(0, target), ...settle(moving, containers), ...rest.slice(target)], moving);
  }
  return null;
}

/**
 * New heights for the moved objects, between their new neighbours (ADR-285).
 *
 * A write replaces the whole record, so writing a neighbour could drop what another person
 * is doing to it. A neighbour is written only when there is no height left before it: old
 * objects of one kind share a height until one of them is ordered.
 */
function heightsFor({ order, moved }: LayerPlan): Map<string, number> {
  const heights = new Map<string, number>();
  let lower = Number.NEGATIVE_INFINITY;
  let index = 0;
  while (index < order.length) {
    if (!moved.has(order[index]!.id)) {
      lower = Math.max(lower, layerKey(order[index]!));
      index += 1;
      continue;
    }
    let end = index;
    let values: number[] | null = null;
    while (!values) {
      while (end < order.length && moved.has(order[end]!.id)) end += 1;
      values = spread(lower, end < order.length ? layerKey(order[end]!) : Number.POSITIVE_INFINITY, end - index);
      if (!values) end += 1;
    }
    for (const value of values) {
      heights.set(order[index]!.id, value);
      lower = value;
      index += 1;
    }
  }
  return heights;
}

/** `count` rising heights strictly between two others, or null when they do not fit. */
function spread(lower: number, upper: number, count: number): number[] | null {
  const from = Number.isFinite(lower) ? lower : Number.isFinite(upper) ? upper - count - 1 : 0;
  const step = Number.isFinite(upper) ? (upper - from) / (count + 1) 
    // One apart, or as far apart as a very large height can tell.
    : Math.max(1, Math.abs(from) * 2 ** -50);
  const values = Array.from({ length: count }, (_, index) => from + step * (index + 1));
  let last = from;
  for (const value of values) {
    if (!(value > last && value < upper)) return null;
    last = value;
  }
  return values;
}

/** Move the selection in the stacking order, in one undo step; false when nothing changed. */
export function reorderWidgets(
  board: BoardDocument,
  ids: readonly string[],
  move: LayerMove,
  overlaps: LayerOverlap,
): boolean {
  const plan = planLayers(board.readWidgets(), ids, move, overlaps);
  if (!plan) return false;
  board.transact(() => {
    for (const [id, z] of heightsFor(plan)) {
      const live = board.readWidget(id);
      if (!live) continue;
      const { zTie: _tie, ...rest } = live;
      board.widgets.set(id, { ...rest, z });
    }
  });
  return true;
}
