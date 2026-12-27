import { creationLayers, withLayer } from "@remo/model/stacking";
import * as Y from "yjs";
import {
  backTextKey,
  bounds,
  notesTextKey,
  paintOrder,
  expandGroups,
  groupMembers,
  joinsWithin,
  kindOf,
  newId,
  orderBetween,
  type KanbanPlacement,
  type KanbanState,
  type TextDeltaOp,
  type Widget,
} from "@remo/model";
import type { BoardDocument } from "./board";
import { cardsOf, cellOrders, readKanban, writeKanbanState } from "./kanbanState";
import { growKanbanToFit } from "./kanbanOps";
import { normalizeDelta, seedTextField } from "./text";
import { descendants } from "./tree";
import { deleteWidgets } from "./widgets";

/**
 * The clipboard: a fragment of a board, and pasting it back.
 *
 * A fragment is plain JSON with its own ids and a version, so it travels between tabs,
 * boards and machines; pasting remaps every id, parent, endpoint and group, in one undo
 * step. Keeping it out of the document class also keeps the class from knowing about the
 * system clipboard (ADR-053).
 */

/* ------------------------------------------------------------ clipboard --- */

/** One widget's text, formatted or not. */
export interface FragmentText {
  delta: TextDeltaOp[];
}

/**
 * A board fragment on the clipboard.
 *
 * Ids are source ids; paste remaps every one of them, so the same payload works in
 * another room without collisions. `roots` is what the user had selected, which is
 * what should be selected again after the paste.
 */
export interface BoardFragment {
  version: 1;
  widgets: Widget[];
  texts: Record<string, FragmentText>;
  /** Back sides keyed by the source widget id (ADR-320); absent on older fragments. */
  backs?: Record<string, FragmentText>;
  /**
   * Slide notes keyed by the source widget id (ADR-337); absent on older fragments.
   *
   * Notes are generic — any copied widget can be a slide — so unlike `backs` they are
   * not limited to sticky notes. Version stays 1: a reader that does not know the
   * field simply drops notes, which is what an old fragment meant.
   */
  notes?: Record<string, FragmentText>;
  kanbans: Record<string, KanbanState>;
  /** Placements for cards, including cards copied without their kanban. */
  placements: Record<string, KanbanPlacement>;
  /** Names of the groups in the fragment, keyed by the source group id (ADR-101). */
  groupNames?: Record<string, string>;
  roots: string[];
}

/** What a copy of a selection takes, and what it cannot take (ADR-373). */
export interface CopyScope {
  /** Everything that goes into the fragment. */
  ids: Set<string>;
  /** Selected or contained objects that stay behind: a timer, a line without both ends. */
  left: Widget[];
}

/**
 * The one answer to "what does copying this selection take".
 *
 * A frame takes its contents, a kanban takes its cards, and a connector comes along only
 * when both of its ends do — a line to an object that was not copied has nothing to join.
 * A timer never comes: the room has one (ADR-075).
 */
export function copyScope(board: BoardDocument, ids: readonly string[]): CopyScope {
  const all = board.readWidgets();
  const asked = new Set<string>();
  for (const id of expandGroups(all, ids)) {
    if (!board.widgets.has(id)) continue;
    asked.add(id);
    for (const childId of descendants(board, id)) asked.add(childId);
  }
  const taken = new Set<string>();
  for (const widget of all) {
    if (asked.has(widget.id) && widget.type !== "connector" && !kindOf(widget.type).single) {
      taken.add(widget.id);
    }
  }
  const lines = all.filter((widget) => widget.type === "connector" && joinsWithin(widget, taken));
  for (const line of lines) taken.add(line.id);
  return { ids: taken, left: all.filter((widget) => asked.has(widget.id) && !taken.has(widget.id)) };
}

/** Capture a selection, with everything it owns; null when nothing in it can be copied. */
export function copyFragment(board: BoardDocument, ids: string[]): BoardFragment | null {
  const included = copyScope(board, ids).ids;
  if (!included.size) return null;
  const all = board.readWidgets();
  const roots = expandGroups(all, ids).filter((id) => included.has(id));

  const widgets = all.filter((widget) => included.has(widget.id));
  const texts: Record<string, FragmentText> = {};
  const backs: Record<string, FragmentText> = {};
  const notes: Record<string, FragmentText> = {};
  const kanbans: Record<string, KanbanState> = {};
  const placements: Record<string, KanbanPlacement> = {};
  const groupNames: Record<string, string> = {};
  for (const widget of widgets) {
    if (!widget.groupId) continue;
    const name = board.groupNames.get(widget.groupId);
    if (name) groupNames[widget.groupId] = name;
  }

  for (const widget of widgets) {
    const delta = board.deltaOf(widget.id);
    if (delta.length) texts[widget.id] = { delta };
    // Notes belong to any slide, so every included widget is asked for them.
    const notesDelta = board.notesDeltaOf(widget.id);
    if (notesDelta.length) notes[widget.id] = { delta: notesDelta };
    if (widget.type === "sticky_note") {
      const back = board.deltaOf(widget.id, backTextKey(widget.id));
      if (back.length) backs[widget.id] = { delta: back };
    }

    if (widget.type === "kanban") {
      const state = board.kanbans.get(widget.id);
      if (state) kanbans[widget.id] = readKanban(state);
    }
    if (widget.type === "card" && widget.parentId) {
      const state = board.kanbans.get(widget.parentId);
      const placement = state ? readKanban(state).cards[widget.id] : undefined;
      if (placement) placements[widget.id] = placement;
    }
  }

  return {
    version: 1,
    widgets,
    texts,
    ...(Object.keys(backs).length ? { backs } : {}),
    ...(Object.keys(notes).length ? { notes } : {}),
    kanbans,
    placements,
    groupNames,
    roots,
  };
}

/** What a cut did to the objects its copy does not hold (ADR-373). */
export interface CutRemainder {
  /** Selected or contained, and still on the board: a timer, a line away from the cut. */
  stayed: Widget[];
  /** Lines deleted with one of their objects while the other stayed; no copy has them. */
  lost: Widget[];
}

/**
 * Take a selection off the board after it was copied (ADR-373).
 *
 * A timer and a line whose objects both stay are kept, even when their section or group
 * goes. A line that loses one object dies with it, selected or not, as after any deletion,
 * and is reported: the copy does not hold it. One undo step.
 */
export function cutWidgets(board: BoardDocument, ids: string[]): CutRemainder {
  const { ids: copied, left } = copyScope(board, ids);
  const lines = board.readWidgets().filter((widget) => widget.type === "connector" && !copied.has(widget.id));
  deleteWidgets(board, ids, { keep: left.map((widget) => widget.id) });
  return {
    stayed: left.filter((widget) => board.widgets.has(widget.id)),
    lost: lines.filter((widget) => !board.widgets.has(widget.id)),
  };
}

export interface PasteOptions {
  /** World-space shift; defaults to a small cascade. */
  offset?: { x: number; y: number };
  /** Put the fragment's top-left corner here instead (right-click paste). */
  at?: { x: number; y: number };
}

/**
 * Paste a fragment into this board as one undo step.
 *
 * Every id is remapped, parent links and connector endpoints are remapped with it,
 * group ids become one new group, and a copied kanban brings a fresh matrix with
 * remapped card ids. A card copied on its own is appended to the end of its cell;
 * if that kanban or cell is gone, the card is dropped rather than left floating. A timer
 * is skipped: the fragment may come from a build that still copied it (ADR-373).
 */
export function pasteFragment(
  board: BoardDocument,
  source: BoardFragment,
  options: PasteOptions = {},
): string[] {
  if (!source || source.version !== 1) return [];
  const fragment = {
    ...source,
    widgets: source.widgets.filter((widget) => !kindOf(widget.type).single),
  };
  if (!fragment.widgets.length) return [];

  const idMap = new Map<string, string>();
  for (const widget of fragment.widgets) {
    idMap.set(widget.id, newId(`${widget.type.slice(0, 4)}_paste`));
  }
  const groupMap = new Map<string, string>();
  for (const widget of fragment.widgets) {
    if (!widget.groupId || groupMap.has(widget.groupId)) continue;
    // A group that came with one member (the other was a timer) is not a group.
    if (groupMembers(fragment.widgets, widget.groupId).length < 2) continue;
    groupMap.set(widget.groupId, newId("grp"));
  }

  // Cards live in a matrix and have no meaningful coordinates, so they must not
  // influence where the rest of the fragment lands.
  const spatial = fragment.widgets.filter(
    (widget) => widget.type !== "card" && widget.type !== "connector",
  );
  const box = bounds(spatial);
  const offset = options.at
    ? { x: options.at.x - box.x, y: options.at.y - box.y }
    : (options.offset ?? { x: 24, y: 24 });

  const inserted = new Set<string>();
  const roots: string[] = [];
  const cards: Array<{
    source: Widget;
    id: string;
    parentId: string;
    placement: KanbanPlacement;
  }> = [];

  board.transact(() => {
    const sourceOrder = paintOrder(fragment.widgets).map(widget => ({
      ...widget, x: widget.x + offset.x, y: widget.y + offset.y,
    }));
    const layers = creationLayers(board, sourceOrder);
    for (const widget of fragment.widgets) {
      const id = idMap.get(widget.id)!;
      const parentId = widget.parentId
        ? (idMap.get(widget.parentId) ??
          (board.widgets.has(widget.parentId) ? widget.parentId : null))
        : null;

      if (widget.type === "card") {
        const placement = fragment.placements[widget.id];
        if (!placement || !parentId) continue;
        cards.push({ source: widget, id, parentId, placement });
      }

      let start: { item: string } | undefined;
      let end: { item: string } | undefined;
      if (widget.type === "connector") {
        const from = widget.start?.item ? idMap.get(widget.start.item) : undefined;
        const to = widget.end?.item ? idMap.get(widget.end.item) : undefined;
        if (!from || !to) continue;
        start = { item: from };
        end = { item: to };
      }

      const groupId = widget.groupId ? groupMap.get(widget.groupId) : undefined;
      const next: Widget = {
        ...withLayer(widget, layers.get(widget.id)!),
        id,
        parentId,
        x: widget.type === "card" ? widget.x : widget.x + offset.x,
        y: widget.type === "card" ? widget.y : widget.y + offset.y,
        ...(widget.type === "connector" ? { start, end } : {}),
      };
      if (groupId) next.groupId = groupId;
      else delete next.groupId;
      // A copy is a new decision, not a second copy of somebody's lock (ADR-107).
      delete next.locked;
      delete next.lockedBy;
      delete next.lockedByName;
      delete next.lockedAt;

      board.widgets.set(id, next);
      const text = fragment.texts[widget.id];
      if (text) seedFragmentText(board, id, text.delta);
      else seedTextField(board, next, next.title ?? next.content ?? "");
      const back = fragment.backs?.[widget.id];
      if (back && next.type === "sticky_note") {
        seedFragmentText(board, backTextKey(id), back.delta);
      }
      // Notes are generic: every pasted copy gets its own `#notes` under the new id,
      // whichever kind of widget it is (ADR-337).
      const notes = fragment.notes?.[widget.id];
      if (notes) seedFragmentText(board, notesTextKey(id), notes.delta);
      inserted.add(id);
    }

    // A copied group keeps its label under the new id; the copy is still a new
    // cluster, not a second name for the source.
    for (const [oldId, name] of Object.entries(fragment.groupNames ?? {})) {
      const groupId = groupMap.get(oldId);
      if (groupId) board.groupNames.set(groupId, name);
    }

    // A copied kanban brings its columns, swimlanes and card placement.
    for (const [oldId, state] of Object.entries(fragment.kanbans)) {
      const kanbanId = idMap.get(oldId);
      if (!kanbanId || !inserted.has(kanbanId)) continue;
      writeKanbanState(board, kanbanId, state, idMap);
    }

    // A card copied on its own goes to the end of the same cell. Cards that came
    // with their kanban were already placed by the matrix above.
    for (const { source, id, parentId, placement } of cards) {
      if (!inserted.has(id)) continue;
      if (source.parentId && fragment.kanbans[source.parentId]) continue;

      const kanban = board.kanbans.get(parentId);
      const state = kanban ? readKanban(kanban) : null;
      const column = state?.columns.find((entry) => entry.id === placement.columnId);
      const lane = state?.swimlanes.find((entry) => entry.id === placement.swimlaneId);
      if (!kanban || !state || !column || !lane) {
        board.widgets.delete(id);
        board.texts.delete(id);
        board.texts.delete(backTextKey(id));
        board.texts.delete(notesTextKey(id));
        inserted.delete(id);
        continue;
      }

      const cell = cellOrders(kanban, placement.columnId, placement.swimlaneId);
      const entry = new Y.Map<unknown>();
      entry.set("columnId", placement.columnId);
      entry.set("swimlaneId", placement.swimlaneId);
      entry.set("order", orderBetween(cell[cell.length - 1]?.order));
      cardsOf(kanban).set(id, entry);
      // A pasted card can fill its cell: the kanban grows with it (ADR-240).
      growKanbanToFit(board, parentId);
    }

    // Never leave a card that the matrix did not accept.
    for (const id of [...inserted]) {
      const widget = board.readWidget(id);
      if (!widget || widget.type !== "card") continue;
      const kanban = widget.parentId ? board.kanbans.get(widget.parentId) : undefined;
      if (!kanban || !cardsOf(kanban).has(id)) {
        board.widgets.delete(id);
        board.texts.delete(id);
        board.texts.delete(backTextKey(id));
        board.texts.delete(notesTextKey(id));
        inserted.delete(id);
      }
    }

    for (const root of fragment.roots) {
      const mapped = idMap.get(root);
      if (mapped && inserted.has(mapped)) roots.push(mapped);
    }
  });

  return roots;
}

/** Write a clipboard text value: rich if any operation carries marks or a line format. */
function seedFragmentText(board: BoardDocument, id: string, delta: TextDeltaOp[]): void {
  // A fragment comes from another tab, board or machine, so its attributes go through
  // the same canonical form as an edit (ADR-252 §2.7): an unknown format or a hostile
  // link cannot enter the document through the clipboard.
  const operations = normalizeDelta(delta);
  if (operations.some((op) => op.attributes && Object.keys(op.attributes).length)) {
    const text = new Y.XmlText();
    let index = 0;
    for (const op of operations) {
      if (!op.insert) continue;
      text.insert(index, op.insert, op.attributes);
      index += op.insert.length;
    }
    board.texts.set(id, text);
    return;
  }

  const text = new Y.Text();
  const plain = operations.map((op) => op.insert).join("");
  if (plain) text.insert(0, plain);
  board.texts.set(id, text);
}

