import { expect, it } from "vitest";
import { paintOrder, rotatedOverlap, type Widget } from "@remo/model";
import { BoardDocument, loadBoard, planLayers, reorderWidgets, type LayerMove } from "./board";

/**
 * ADR-378 §2 in rooms nobody thought of: whatever a layer command does, an object that is
 * above the plate of a container it stands in, at any depth, is above it afterwards too.
 */

const MOVES: readonly LayerMove[] = ["front", "forward", "backward", "back"];

/** What a line can end on. */
const ENDS = ["frame", "kanban", "card", "sticky_note"];

/** A small repeatable generator, so a failure names the room that shows it. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) | 0;
    return (state >>> 0) / 2 ** 32;
  };
}

/** Sections up to several levels deep, kanbans with cards, notes and lines, in any order of heights. */
function roomOf(random: () => number): BoardDocument {
  const widgets: Widget[] = [];
  const any = (...types: string[]) => {
    const fitting = widgets.filter((widget) => !types.length || types.includes(widget.type));
    return fitting[Math.floor(random() * fitting.length)];
  };
  const count = 6 + Math.floor(random() * 14);
  for (let index = 0; index < count; index += 1) {
    const dice = random();
    const base = { id: `w${index}`, parentId: null, y: 0, style: {}, z: random() * 100 };
    const home = random() < 0.7 ? any("frame") : undefined;
    const inHome = home ? { parentId: home.id, x: home.x + (random() - 0.5) * home.width * 0.4 } : { x: random() * 900 };
    if (index === 0 || dice < 0.35) {
      const width = home ? home.width / 2 : 400 + random() * 500;
      widgets.push({ ...base, ...inHome, type: "frame", width, height: width });
    } else if (dice < 0.42) {
      widgets.push({ ...base, x: inHome.x, type: "kanban", width: 90, height: 90 });
    } else if (dice < 0.52 && any("kanban")) {
      widgets.push({ ...base, x: 0, type: "card", parentId: any("kanban")!.id, width: 60, height: 40 });
    } else if (dice < 0.68) {
      widgets.push({ ...base, x: 0, type: "connector", width: 0, height: 0, start: { item: any(...ENDS)!.id }, end: { item: any(...ENDS)!.id } });
    } else {
      widgets.push({ ...base, ...inHome, type: "sticky_note", width: 100, height: 100 });
    }
  }
  const board = new BoardDocument();
  loadBoard(board, { id: "b", title: "", widgets }, {});
  return board;
}

const layered = (widgets: readonly Widget[]) => paintOrder(widgets.filter((widget) => widget.type !== "card"));
const overlaps = (a: Widget, b: Widget) =>
  a.type === "connector" || b.type === "connector" ? (a.id + b.id).length % 2 === 0 : rotatedOverlap(a, b);

/** The stored containers of an object, and of both ends of a line. */
function homesOf(byId: ReadonlyMap<string, Widget>, widget: Widget): string[] {
  if (widget.type === "connector") {
    return [widget.start?.item, widget.end?.item].flatMap((id) => (id && byId.has(id) ? homesOf(byId, byId.get(id)!) : []));
  }
  const homes: string[] = [];
  for (let parent = widget.parentId; parent && !homes.includes(parent); parent = byId.get(parent)?.parentId ?? null) homes.push(parent);
  return homes;
}

it("never puts contents under their own container, nor lowers an object nobody chose", () => {
  const broken: string[] = [];
  for (let seed = 1; seed <= 1500; seed += 1) {
    const random = randomOf(seed);
    const board = roomOf(random);
    for (let step = 0; step < 4; step += 1) {
      const widgets = board.readWidgets();
      const byId = new Map(widgets.map((widget) => [widget.id, widget]));
      const before = layered(widgets);
      // One object, several, or a container with some of its contents.
      const chosen = before.filter(() => random() < (step % 2 ? 0.35 : 0.1)).map((widget) => widget.id);
      if (!chosen.length) chosen.push(before[Math.floor(random() * before.length)]!.id);
      const move = MOVES[Math.floor(random() * MOVES.length)]!;
      const moved = planLayers(widgets, chosen, move, overlaps)?.moved ?? new Set<string>();
      reorderWidgets(board, chosen, move, overlaps);

      const after = layered(board.readWidgets());
      const was = new Map(before.map((widget, index) => [widget.id, index]));
      const now = new Map(after.map((widget, index) => [widget.id, index]));
      const say = (what: string) => broken.push(`room ${seed}.${step}, ${move} ${chosen.join(" ")}: ${what}`);
      for (const widget of before) {
        for (const home of homesOf(byId, widget)) {
          if (!was.has(home) || was.get(widget.id)! < was.get(home)!) continue;
          // A line that was chosen itself may go under a section that holds only one end of it.
          const wholly = widget.type !== "connector" || !chosen.includes(widget.id);
          if (wholly && now.get(widget.id)! < now.get(home)!) say(`${widget.id} is under its ${home}`);
        }
        if (chosen.includes(widget.id) || !moved.has(widget.id)) continue;
        const sank = before.find((other) => !moved.has(other.id) && was.get(other.id)! < was.get(widget.id)! && now.get(other.id)! > now.get(widget.id)!);
        if (sank) say(`${widget.id} went under ${sank.id}`);
      }
    }
  }
  expect(broken.slice(0, 5)).toEqual([]);
}, 60_000);
