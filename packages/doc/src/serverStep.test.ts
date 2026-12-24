import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  adoptServerWrite, BoardDocument, createSticky, dropServerWrite, hasEffect, loadBoard, passServerWrite, readServerWrite,
  type ServerWrite,
} from "./index";
import { moveWidgets } from "./widgets";

/** A server write that becomes this person's step of ⌘Z (ADR-361). */

const picture = (id: string, fileId: string, height = 100): Widget =>
  ({ id, type: "image", x: 0, y: 0, width: 100, height, fileId, naturalWidth: 100, naturalHeight: height }) as Widget;

/**
 * Two people and the server. The wire holds what is sent until `sync`, so a test decides
 * what each side had seen when it wrote; `sent` counts what leaves this person's tab.
 */
function room() {
  const me = new BoardDocument();
  const other = new BoardDocument();
  const server = new Y.Doc();
  const seen: ServerWrite[] = [];
  let sent = 0;
  me.doc.on("update", (_: Uint8Array, origin: unknown) => { if (origin !== "wire") sent += 1; });
  me.widgets.observe((event) => {
    for (const id of event.keysChanged) {
      const write = id && readServerWrite(me, event, id);
      if (write) seen.push(write);
    }
  });
  const pass = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), "wire");
  const sync = () => {
    for (const doc of [me.doc, other.doc]) pass(doc, server);
    for (const doc of [me.doc, other.doc]) pass(server, doc);
  };
  /** The server writes on top of all it has; the write reaches both people. */
  const write = (widget: Widget): ServerWrite => {
    sync();
    server.getMap("widgets").set(widget.id, widget);
    pass(server, other.doc);
    pass(server, me.doc);
    return seen.at(-1)!;
  };
  return { me, other, server, sync, pass, write, seen, sent: () => sent };
}

const files = (board: BoardDocument) => board.snapshot().widgets.map((w) => w.fileId).sort();
const edits = {
  move: (board: BoardDocument) => moveWidgets(board, [{ id: "a", x: 40, y: 0 }]),
  lock: (board: BoardDocument) =>
    board.transact(() => board.widgets.set("a", { ...board.widgets.get("a")!, locked: true } as Widget)),
  delete: (board: BoardDocument) => board.transact(() => board.widgets.delete("a")),
};

it("runs on the Yjs whose internals serverStep.ts was written against", () => {
  // A failure here is a reminder, not a defect: read UndoManager.js and Item.js of the new
  // version (`_map`, `left`, `keep`, `redone`, StackItem), then change the number.
  const path = createRequire(import.meta.url).resolve("yjs/package.json");
  expect(JSON.parse(readFileSync(path, "utf8")).version).toBe("13.6.33");
});

describe("adoptServerWrite", () => {
  it("writes nothing to the document, for a new picture and for a replaced one", () => {
    const { me, write, sent } = room();
    adoptServerWrite(me, write(picture("a", "f1")));
    adoptServerWrite(me, write(picture("a", "f2")));
    expect(sent()).toBe(0);
    expect(me.undo.undoStack).toHaveLength(2);
  });

  it("makes the same step Yjs makes of a local edit", () => {
    const { me, write } = room();
    write(picture("a", "f1"));
    const server = adoptServerWrite(me, write(picture("a", "f2")))!;
    me.transact(() => me.widgets.set("a", picture("a", "f3")));
    const local = me.undo.undoStack.at(-1)!;
    expect(Object.keys(server).sort()).toEqual(Object.keys(local).sort());
    const shape = (step: typeof local) => [step.insertions, step.deletions].map((set) =>
      [...set.clients.values()].map((ranges) => ranges.map(({ len }) => len)));
    expect(shape(server)).toEqual(shape(local));
  });

  it("undoes and redoes a created picture for everybody", () => {
    const { me, other, write, sync } = room();
    adoptServerWrite(me, write(picture("a", "f1")));
    for (let i = 0; i < 3; i += 1) {
      me.undoOnce(); sync();
      expect([files(me), files(other)]).toEqual([[], []]);
      me.redoOnce(); sync();
      expect([files(me), files(other)]).toEqual([["f1"], ["f1"]]);
    }
  });

  it("brings back the previous file and size after Yjs has collected what it could", () => {
    const { me, other, write, sync } = room();
    adoptServerWrite(me, write(picture("a", "f1", 60)));
    adoptServerWrite(me, write(picture("a", "f2", 150)));
    // Later transactions collect and merge around the replaced item.
    for (let i = 0; i < 5; i += 1) write(picture("b", `g${i}`));
    me.undoOnce(); sync();
    expect(me.readWidget("a")).toMatchObject({ fileId: "f1", height: 60 });
    expect(other.readWidget("a")).toMatchObject({ fileId: "f1", height: 60 });
    me.redoOnce(); sync();
    expect(other.readWidget("a")).toMatchObject({ fileId: "f2", height: 150 });
    me.undoOnce(); me.undoOnce(); sync();
    expect(files(other)).toEqual(["g4"]);
  });

  it("keeps the person's earlier steps on the picture reachable, both ways", () => {
    const { me, other, write, sync } = room();
    me.setTitle("before");
    adoptServerWrite(me, write(picture("a", "f1")));
    moveWidgets(me, [{ id: "a", x: 70, y: 0 }]);
    adoptServerWrite(me, write({ ...me.widgets.get("a")!, fileId: "f2" } as Widget));
    const seen = () => {
      sync();
      expect(other.readWidget("a")).toEqual(me.readWidget("a"));
      const widget = me.readWidget("a");
      return widget ? [widget.fileId, widget.x] : null;
    };
    const states = [seen()];
    for (let i = 0; i < 3; i += 1) { me.undoOnce(); states.push(seen()); }
    for (let i = 0; i < 3; i += 1) { me.redoOnce(); states.push(seen()); }
    expect(states).toEqual([["f2", 70], ["f1", 70], ["f1", 0], null, ["f1", 0], ["f1", 70], ["f2", 70]]);
    expect(me.title).toBe("before");
  });

  it("makes one step of one drop, and a new step after another edit", () => {
    const { me, write } = room();
    const step = adoptServerWrite(me, write(picture("a", "f1")));
    expect(adoptServerWrite(me, write(picture("b", "f2")), step)).toBe(step);
    moveWidgets(me, [{ id: "a", x: 10, y: 0 }]);
    expect(adoptServerWrite(me, write(picture("c", "f3")), step)).not.toBe(step);
    me.undoOnce();
    expect(files(me)).toEqual(["f1", "f2"]);
    me.undoOnce();
    me.undoOnce();
    expect(files(me)).toEqual([]);
    me.redoOnce();
    expect(files(me)).toEqual(["f1", "f2"]);
  });

  it("ends what could be redone, like any edit", () => {
    const { me, write } = room();
    createSticky(me, "note", { x: 0, y: 0 });
    me.undoOnce();
    adoptServerWrite(me, write(picture("a", "f1")));
    expect(me.canRedo).toBe(false);
  });

  it("does not let typed letters join the picture's step", () => {
    const { me, write } = room();
    const step = adoptServerWrite(me, write(picture("a", "f1")));
    me.transact(() => me.meta.set("title", "x"), undefined, { merge: true });
    expect(me.undo.undoStack.at(-1)).not.toBe(step);
  });

  it("goes with the rest of the history when the room is replaced, and releases the old file", () => {
    const { me, write } = room();
    adoptServerWrite(me, write(picture("a", "f1")));
    const second = write(picture("a", "f2"));
    adoptServerWrite(me, second);
    const { replaced } = second;
    expect(replaced!.keep).toBe(true);
    loadBoard(me, { widgets: [] } as never, {});
    expect(me.canUndo).toBe(false);
    expect(replaced!.keep).toBe(false);
    me.undoOnce();
    expect(files(me)).toEqual([]);
  });
});

describe("another person edits the picture at the same time", () => {
  for (const kind of ["upload", "replace"] as const) {
    for (const act of ["move", "lock", "delete"] as const) {
      // Client ids decide who wins a conflict in Yjs, and they are random: repeat.
      it(`keeps their ${act} made before my tab heard of the ${kind}`, () => {
        for (let i = 0; i < 30; i += 1) {
          const { me, other, write, sync } = room();
          if (kind === "replace") write(picture("a", "f0"));
          const mine = write(picture("a", "f1"));
          edits[act](other);
          const theirs = other.widgets.get("a");
          adoptServerWrite(me, mine);
          sync();
          expect(me.widgets.get("a")).toEqual(theirs);
          expect(other.widgets.get("a")).toEqual(theirs);
        }
      });

      it(`answers ⌘Z after their ${act} as it does for an edit of my own (${kind})`, () => {
        const outcome = (byServer: boolean) => {
          const { me, other, write, sync } = room();
          const mine = (fileId: string) => {
            if (byServer) adoptServerWrite(me, write(picture("a", fileId)));
            else me.transact(() => me.widgets.set("a", picture("a", fileId)));
            sync();
          };
          if (kind === "replace") mine("f0");
          mine("f1");
          edits[act](other); sync();
          return ["undoOnce", "undoOnce", "redoOnce", "redoOnce"].map((step) => {
            me[step as "undoOnce"](); sync();
            expect(other.widgets.get("a")).toEqual(me.widgets.get("a"));
            return me.widgets.get("a") ?? null;
          });
        };
        const answers = outcome(true);
        expect(answers).toEqual(outcome(false));
        // A move or a lock is never taken back by somebody else's ⌘Z.
        if (act === "move") expect(answers.every((widget) => widget?.x === 40)).toBe(true);
        if (act === "lock") expect(answers.every((widget) => widget?.locked)).toBe(true);
      });
    }

    it(`shows them one change for one ${kind}`, () => {
      const { me, other, write, sync } = room();
      if (kind === "replace") write(picture("a", "f0"));
      sync();
      const states: Array<string | null> = [];
      other.widgets.observe(() => states.push(other.widgets.get("a")?.fileId ?? null));
      adoptServerWrite(me, write(picture("a", "f1")));
      sync();
      expect(states).toEqual(["f1"]);
    });
  }

  it("undoes the other pictures of a drop and leaves the one they moved", () => {
    const { me, other, write, sync } = room();
    const step = adoptServerWrite(me, write(picture("a", "f1")));
    adoptServerWrite(me, write(picture("b", "f2")), step);
    sync(); edits.move(other); sync();
    expect(hasEffect(me, step!)).toBe(true);
    me.undoOnce(); sync();
    expect([files(me), me.readWidget("a")?.x]).toEqual([["f1"], 40]);
    me.redoOnce(); sync();
    expect([files(other), other.readWidget("a")?.x]).toEqual([["f1", "f2"], 40]);
  });

  it("knows when their edits left nothing to undo", () => {
    const { me, other, write, sync } = room();
    const step = adoptServerWrite(me, write(picture("a", "f1")))!;
    sync(); edits.delete(other); sync();
    expect(hasEffect(me, step)).toBe(false);
  });

  it("claims nothing when the write arrives together with their change", () => {
    for (const act of ["move", "delete"] as const) {
      const { me, other, server, pass, seen } = room();
      server.getMap("widgets").set("a", picture("a", "f1"));
      pass(server, other.doc);
      edits[act](other);
      pass(other.doc, server);
      pass(server, me.doc);
      expect(seen).toEqual([]);
    }
  });

  it("claims nothing after they have changed it", () => {
    const { me, other, write, sync } = room();
    const mine = write(picture("a", "f1"));
    edits.move(other); sync();
    expect(adoptServerWrite(me, mine)).toBeUndefined();
    expect(me.canUndo).toBe(false);
  });
});

describe("dropServerWrite", () => {
  it("removes a cancelled picture without a step and keeps redo", () => {
    const { me, other, write, sync } = room();
    me.setTitle("one");
    me.undoOnce();
    dropServerWrite(me, write(picture("a", "f1"))); sync();
    expect(files(other)).toEqual([]);
    expect([me.canUndo, me.canRedo]).toEqual([false, true]);
  });

  it("returns the previous file of a cancelled replacement, and earlier steps still work", () => {
    const { me, other, write, sync } = room();
    adoptServerWrite(me, write(picture("a", "f1")));
    dropServerWrite(me, write(picture("a", "f2"))); sync();
    expect(files(other)).toEqual(["f1"]);
    me.undoOnce(); sync();
    expect(files(other)).toEqual([]);
  });

  it("does not take an edit another person makes at the same moment", () => {
    for (let i = 0; i < 30; i += 1) {
      for (const act of ["move", "lock", "delete"] as const) {
        const { me, other, write, sync } = room();
        const mine = write(picture("a", "f1"));
        edits[act](other);
        const theirs = other.widgets.get("a");
        dropServerWrite(me, mine); sync();
        expect(me.widgets.get("a")).toEqual(theirs);
        expect(other.widgets.get("a")).toEqual(theirs);
      }
    }
  });

  it("leaves a picture they have already changed", () => {
    const { me, other, write, sync } = room();
    const mine = write(picture("a", "f1"));
    edits.move(other); sync();
    dropServerWrite(me, mine);
    expect(me.readWidget("a")?.x).toBe(40);
  });
});

describe("a replacement that leaves no step", () => {
  // Yjs folds the removed versions of a picture together, so one earlier step is not enough
  // to see whether the link reaches the version that undo reads.
  for (const [name, settle] of [["the same file", passServerWrite], ["a cancelled one", dropServerWrite]] as const) {
    for (const server of [false, true]) {
      it(`keeps every earlier step on the picture (${name}, ${server ? "replaced" : "moved"} before)`, () => {
        const { me, other, write, sync } = room();
        createSticky(me, "note", { x: 0, y: 0 });
        adoptServerWrite(me, write(picture("a", "f1")));
        for (const x of [10, 20]) {
          if (server) adoptServerWrite(me, write({ ...picture("a", "f1"), x } as Widget));
          else moveWidgets(me, [{ id: "a", x, y: 0 }]);
          sync();
        }
        const now = me.widgets.get("a")!;
        settle(me, write(name === "the same file" ? { ...now } : { ...now, fileId: "f2" } as Widget));
        const places = [];
        for (let i = 0; i < 3; i += 1) {
          me.undoOnce(); sync();
          places.push(other.widgets.get("a")?.x ?? null);
        }
        expect(places).toEqual([10, 0, null]);
        expect(me.readWidget("note")).toBeDefined();
        for (const x of [0, 10, 20]) {
          me.redoOnce(); sync();
          expect(other.widgets.get("a")).toMatchObject({ x, fileId: "f1" });
        }
      });
    }
  }

  it("does not hold on to what others do to other objects meanwhile", () => {
    const { me, other, sync, seen } = room();
    createSticky(other, "note", { x: 0, y: 0 }); sync();
    const before = me.widgets._map.get("note")!;
    moveWidgets(other, [{ id: "note", x: 50, y: 0 }]); sync();
    expect(before.keep).toBe(false);
    expect(seen).toEqual([]);
  });
});
