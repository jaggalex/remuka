import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { layerKey, paintOrder, rotatedOverlap, type Widget } from "@remo/model";
import { BoardDocument, loadBoard, planLayers, reorderWidgets, setLocked, type LayerMove } from "./board";

/** The rules of ADR-378: plates stay under their contents, and a step passes what it covers. */

const at = (id: string, x: number, extra: Partial<Widget> = {}): Widget => ({
  id, type: "sticky_note", parentId: null, x, y: 0, width: 100, height: 100, style: {}, ...extra,
});
const frame = (id: string, x: number, width: number, extra: Partial<Widget> = {}) =>
  at(id, x, { type: "frame", width, height: width, ...extra });
const line = (id: string, from: string, to: string, extra: Partial<Widget> = {}) =>
  at(id, 0, { type: "connector", start: { item: from }, end: { item: to }, ...extra });

/** The widgets as stored, furthest back first. */
function stacked(...widgets: Widget[]): BoardDocument {
  const board = new BoardDocument();
  loadBoard(board, { id: "b", title: "", widgets: widgets.map((widget, index) => ({ z: index + 1, ...widget })) }, {});
  return board;
}
const order = (board: BoardDocument) =>
  paintOrder(board.readWidgets().filter((widget) => widget.type !== "card")).map((widget) => widget.id).join(" ");
/** Lines have no box here; the canvas knows their route (`overlap.test.ts`). */
const boxes = (a: Widget, b: Widget) => rotatedOverlap(a, b);
const run = (board: BoardDocument, ids: string[], move: LayerMove) => reorderWidgets(board, ids, move, boxes);

describe("a container that «To back» raises out of its own section (D1 of the check)", () => {
  it("takes its contents along, whatever covered it", () => {
    // An older section with a note, dropped into a newer and larger one: both are under it.
    const board = stacked(frame("A", 0, 300, { parentId: "B" }), at("a", 0, { parentId: "A" }), frame("B", 0, 800), at("free", 0));
    run(board, ["A"], "back");
    expect(order(board)).toBe("B A a free");
    board.undoOnce();
    expect(order(board)).toBe("A a B free");
  });

  it("does so three levels deep, with a kanban, its lines, and several objects chosen", () => {
    const room = () => stacked(
      frame("A", 0, 400, { parentId: "B" }), frame("N", 0, 200, { parentId: "A" }), at("n", 0, { parentId: "N" }),
      at("k", 100, { type: "kanban" }), at("c", 100, { type: "card", parentId: "k" }), at("d", 100, { type: "card", parentId: "k" }),
      line("l", "c", "d"), line("out", "n", "free"), frame("B", 0, 800, { parentId: "C" }), frame("C", 0, 900), at("free", 2000),
    );
    const cases: [string[], string][] = [
      [["A"], "B C A N n k l out free"],
      [["A", "n"], "B C A N n k l out free"],
      [["N"], "A k l B C N n out free"],
      [["A", "free"], "free B C A N n k l out"],
      [["B"], "C B A N n k l out free"],
    ];
    for (const [ids, expected] of cases) {
      const board = room();
      run(board, ids, "back");
      expect(order(board), ids.join("+")).toBe(expected);
    }
  });
});

describe("an object never goes under the plate it stands on (UX-084)", () => {
  it("stops above its frame and below its neighbours", () => {
    const board = stacked(at("free", 0), frame("f", 0, 600), at("a", 0, { parentId: "f" }), at("b", 0, { parentId: "f" }));
    run(board, ["b"], "back");
    expect(order(board)).toBe("free f b a");
    expect(run(board, ["b"], "back")).toBe(false);
    expect(run(board, ["b"], "backward")).toBe(false);
  });

  it("keeps every kind of plate under its contents, however deep", () => {
    const table = { layout: { kind: "table", rows: [], columns: [] } } as Partial<Widget>;
    const board = stacked(
      at("free", 0),
      frame("outer", 0, 900),
      frame("table", 0, 600, { parentId: "outer", ...table }),
      at("x", 0),
      at("a", 0, { parentId: "table" }),
    );
    run(board, ["a"], "back");
    expect(order(board)).toBe("free outer table a x");
    run(board, ["table"], "back");
    expect(order(board)).toBe("free outer table a x");
  });

  it("holds a kanban and a timer that lie wholly in a section, and lets a larger one under it", () => {
    const board = stacked(
      frame("f", 0, 600),
      at("s", 0, { parentId: "f" }),
      at("k", 0, { type: "kanban", width: 300, height: 300 }),
      at("t", 0, { type: "timer" }),
      at("wide", 0, { type: "kanban", width: 900, height: 300 }),
    );
    run(board, ["k", "t"], "back");
    expect(order(board)).toBe("f k t s wide");
    run(board, ["wide"], "back");
    expect(order(board)).toBe("wide f k t s");
  });

  it("holds a line whose two objects stand in one container, the cards of a kanban included", () => {
    const card = (id: string) => at(id, 0, { type: "card", parentId: "k" });
    const board = stacked(
      at("out", 900), frame("f", 0, 600), at("a", 0, { parentId: "f" }), at("b", 0, { parentId: "f" }),
      at("k", 2000, { type: "kanban" }), card("c1"), card("c2"),
      line("inside", "a", "b"), line("across", "a", "out"), line("cards", "c1", "c2"),
    );
    run(board, ["inside"], "back");
    run(board, ["cards"], "back");
    expect(order(board)).toBe("out f inside a b k cards across");
    // One end outside: the line is not of the frame and goes under it, as before.
    run(board, ["across"], "back");
    expect(order(board)).toBe("across out f inside a b k cards");
  });

  it("sends an object outside the frame under it, as before", () => {
    const board = stacked(frame("f", 0, 600), at("free", 0));
    run(board, ["free"], "back");
    expect(order(board)).toBe("free f");
  });

  it("brings back what an older command hid: from the object and from its frame", () => {
    const hidden = () => stacked(at("a", 0, { parentId: "f" }), frame("f", 0, 600), at("b", 0, { parentId: "f" }));
    for (const move of ["back", "forward"] as const) {
      const board = hidden();
      run(board, ["a"], move);
      expect(order(board), move).toBe("f a b");
    }
    const fronted = hidden();
    run(fronted, ["a"], "front");
    expect(order(fronted)).toBe("f b a");
    // The hidden object cannot be clicked, but its frame can.
    for (const move of ["back", "backward", "front"] as const) {
      const board = hidden();
      run(board, ["f"], move);
      expect(order(board), move).toBe("f a b");
    }
  });
});

describe("a container that goes up takes its contents along", () => {
  const board = () => stacked(
    frame("f", 0, 600), at("a", 0, { parentId: "f" }), frame("g", 400, 600), at("b", 400, { parentId: "g" }),
    line("l", "a", "b", { z: 1.5 }),
  );
  it("to the front and past one object", () => {
    const front = board();
    run(front, ["f"], "front");
    expect(order(front)).toBe("g b f l a");
    const step = board();
    run(step, ["f"], "forward");
    expect(order(step)).toBe("g f l a b");
  });

  it("goes down alone, because nothing is hidden by it", () => {
    const back = board();
    run(back, ["g"], "back");
    expect(order(back)).toBe("g f l a b");
  });
});

describe("a step passes the nearest object it covers (UX-028)", () => {
  // A, then three objects that do not touch it, then E over A.
  const board = () => stacked(at("a", 0), at("b", 300), at("c", 600), at("d", 900), at("e", 40));

  it("is seen on the first press, and the next has nothing to pass", () => {
    const down = board();
    expect(run(down, ["e"], "backward")).toBe(true);
    expect(order(down)).toBe("e a b c d");
    expect(run(down, ["e"], "backward")).toBe(false);
    down.undoOnce();
    expect(order(down)).toBe("a b c d e");
    expect(run(down, ["e"], "forward")).toBe(false);
  });

  it("does not count the empty corner of a turned object", () => {
    const turned = stacked(at("a", 0, { type: "shape", rotation: 45 }), at("b", 115, { y: 60 }));
    expect(run(turned, ["b"], "backward")).toBe(false);
    turned.widgets.set("b", { ...turned.readWidget("b")!, x: 80 });
    expect(run(turned, ["b"], "backward")).toBe(true);
  });

  it("moves a selection past one object and keeps its inner order", () => {
    const pile = stacked(at("a", 0), at("b", 300), at("over", 0), at("far", 300));
    run(pile, ["a", "b"], "forward");
    expect(order(pile)).toBe("over a b far");
    run(pile, ["a", "b"], "forward");
    expect(order(pile)).toBe("over far a b");
    run(pile, ["a", "b"], "backward");
    expect(order(pile)).toBe("over a b far");
  });

  it("orders a locked object and passes one", () => {
    const pile = board();
    setLocked(pile, ["a", "e"], true);
    run(pile, ["e"], "backward");
    expect(order(pile)).toBe("e a b c d");
  });
});

describe("what a layer command writes", () => {
  it("touches only the objects it moves, so another person's change survives", () => {
    const left = stacked(at("a", 0), at("b", 0), at("c", 0), at("d", 0));
    const right = new BoardDocument();
    Y.applyUpdate(right.doc, Y.encodeStateAsUpdate(left.doc));
    run(left, ["d"], "back");
    run(right, ["c"], "front");
    right.widgets.set("b", { ...right.readWidget("b")!, x: 777 });
    const [one, two] = [Y.encodeStateAsUpdate(left.doc), Y.encodeStateAsUpdate(right.doc)];
    Y.applyUpdate(left.doc, two);
    Y.applyUpdate(right.doc, one);
    expect(order(left)).toBe("d a b c");
    expect(order(right)).toBe(order(left));
    expect(left.readWidget("b")!.x).toBe(777);
  });

  it("separates old objects that share a height, and always finds room", () => {
    const board = new BoardDocument();
    loadBoard(board, { id: "b", title: "", widgets: ["a", "b", "c"].map((id) => at(id, 0)) }, {});
    run(board, ["c"], "backward");
    expect(order(board)).toBe("a c b");
    // Heights halve on every pass until a double cannot tell them apart.
    for (let turn = 0; turn < 120; turn += 1) run(board, [turn % 2 ? "c" : "b"], "backward");
    expect(order(board)).toBe("a c b");
    const keys = ["a", "c", "b"].map((id) => layerKey(board.readWidget(id)!));
    expect(keys[0]! < keys[1]! && keys[1]! < keys[2]!).toBe(true);
  });

  it("survives a loop of parents", () => {
    const board = stacked(frame("f", 0, 600, { parentId: "g" }), frame("g", 0, 600, { parentId: "f" }), at("a", 0, { parentId: "f" }));
    for (const move of ["front", "back", "forward", "backward"] as const) run(board, ["f", "a"], move);
    expect(order(board).split(" ").sort()).toEqual(["a", "f", "g"]);
  });

  it("answers in time in a room with 500 objects", () => {
    const widgets = Array.from({ length: 500 }, (_, index) =>
      at(`n${index}`, (index % 25) * 80, { y: Math.floor(index / 25) * 80, z: index }));
    const started = performance.now();
    planLayers(widgets, widgets.slice(0, 250).map((widget) => widget.id), "backward", boxes);
    planLayers(widgets, ["n499"], "forward", boxes);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
