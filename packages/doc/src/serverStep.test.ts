import type { Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { adoptServerWrite, BoardDocument, dropServerWrite } from "./index";
import { moveWidgets } from "./widgets";

/** A server write that becomes this person's step of ⌘Z (ADR-361). */

const picture = (id: string, fileId: string, height = 100): Widget =>
  ({ id, type: "image", x: 0, y: 0, width: 100, height, fileId, naturalWidth: 100, naturalHeight: height }) as Widget;

/** Two peers on one room; the second one also plays the server. */
function room() {
  const me = new BoardDocument();
  const other = new BoardDocument();
  me.doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "wire") Y.applyUpdate(other.doc, update, "wire");
  });
  other.doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "wire") Y.applyUpdate(me.doc, update, "wire");
  });
  const write = (widget: Widget) => other.doc.transact(() => other.widgets.set(widget.id, widget), "server");
  return { me, other, write };
}

const files = (board: BoardDocument) => board.snapshot().widgets.map((w) => w.fileId);

describe("adoptServerWrite", () => {
  it("leaves a server write out of the history until it is adopted", () => {
    const { me, write } = room();
    write(picture("a", "f1"));
    expect(me.canUndo).toBe(false);
    adoptServerWrite(me, "a", null);
    expect(me.canUndo).toBe(true);
  });

  it("undoes and redoes a created picture for everybody", () => {
    const { me, other, write } = room();
    write(picture("a", "f1"));
    adoptServerWrite(me, "a", null);
    me.undoOnce();
    expect([files(me), files(other)]).toEqual([[], []]);
    me.redoOnce();
    expect([files(me), files(other)]).toEqual([["f1"], ["f1"]]);
  });

  it("brings back the previous file and size of a replaced picture", () => {
    const { me, other, write } = room();
    const before = picture("a", "f1", 60);
    write(before);
    adoptServerWrite(me, "a", null);
    write(picture("a", "f2", 150));
    adoptServerWrite(me, "a", before);
    me.undoOnce();
    expect(me.readWidget("a")).toMatchObject({ fileId: "f1", height: 60 });
    expect(other.readWidget("a")).toMatchObject({ fileId: "f1", height: 60 });
    me.redoOnce();
    expect(other.readWidget("a")).toMatchObject({ fileId: "f2", height: 150 });
    me.undoOnce();
    me.undoOnce();
    expect(files(other)).toEqual([]);
  });

  it("keeps the person's earlier steps on the picture reachable, both ways", () => {
    const { me, other, write } = room();
    me.setTitle("before");
    write(picture("a", "f1"));
    adoptServerWrite(me, "a", null);
    moveWidgets(me, [{ id: "a", x: 70, y: 0 }]);
    const moved = me.widgets.get("a")!;
    write({ ...moved, fileId: "f2" } as Widget);
    adoptServerWrite(me, "a", moved);
    const seen = () => {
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
    write(picture("a", "f1"));
    const step = adoptServerWrite(me, "a", null);
    me.stopCapturing();
    write(picture("b", "f2"));
    expect(adoptServerWrite(me, "b", null, step)).toBe(step);
    moveWidgets(me, [{ id: "a", x: 10, y: 0 }]);
    write(picture("c", "f3"));
    expect(adoptServerWrite(me, "c", null, step)).not.toBe(step);
    me.undoOnce();
    expect(files(me).sort()).toEqual(["f1", "f2"]);
    me.undoOnce();
    me.undoOnce();
    expect(files(me)).toEqual([]);
  });

  it("does not take back what another person did to the picture or beside it", () => {
    const { me, other, write } = room();
    write(picture("a", "f1"));
    adoptServerWrite(me, "a", null);
    write(picture("theirs", "f9"));
    moveWidgets(other, [{ id: "a", x: 40, y: 0 }]);
    me.undoOnce();
    expect(files(me).sort()).toEqual(["f1", "f9"]);
    expect(me.readWidget("a")?.x).toBe(40);
  });

  it("does not let typed letters join the picture's step", () => {
    const { me, write } = room();
    write(picture("a", "f1"));
    const step = adoptServerWrite(me, "a", null);
    me.transact(() => me.meta.set("title", "x"), undefined, { merge: true });
    expect(me.undo.undoStack.at(-1)).not.toBe(step);
  });

  it("answers for a picture that is gone", () => {
    const { me } = room();
    expect(adoptServerWrite(me, "nope", null)).toBeUndefined();
    expect(me.canUndo).toBe(false);
  });
});

describe("dropServerWrite", () => {
  it("removes a cancelled picture without a step and keeps redo", () => {
    const { me, other, write } = room();
    me.setTitle("one");
    me.undoOnce();
    write(picture("a", "f1"));
    dropServerWrite(me, "a", null);
    expect(files(other)).toEqual([]);
    expect([me.canUndo, me.canRedo]).toEqual([false, true]);
  });
});
