import { backTextKey, notesTextKey, type Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BoardDocument, copyFragment, pasteFragment } from "./board";
import { setWidgetNotes } from "./text";
import { createWidget, deleteWidget, deleteWidgets } from "./widgets";

function widget(id: string, type: Widget["type"], parentId: string | null = null): Widget {
  return { id, type, parentId, x: 0, y: 0, width: 200, height: 120 };
}

function boardWithSlide(): BoardDocument {
  const board = new BoardDocument();
  createWidget(board, widget("f1", "frame"));
  createWidget(board, widget("s1", "sticky_note", "f1"));
  return board;
}

/** Seed notes the way the editor does: directly under the registry key. */
function seedNotes(board: BoardDocument, id: string, value: string, rich = false): Y.Text {
  const text = rich ? new Y.XmlText() : new Y.Text();
  if (text instanceof Y.XmlText) text.insert(0, value, { bold: true });
  else text.insert(0, value);
  board.texts.set(notesTextKey(id), text);
  return text;
}

const byId = (board: BoardDocument, id: string) =>
  board.snapshot().widgets.find((widget) => widget.id === id)!;

describe("slide notes in the document (ADR-337)", () => {
  it("materialises notes on a frame and on a sticky note", () => {
    const board = boardWithSlide();
    seedNotes(board, "f1", "frame notes");
    seedNotes(board, "s1", "sticky notes");

    const snapshot = board.snapshot();
    expect(snapshot.widgets.find((widget) => widget.id === "f1")?.notes).toBe("frame notes");
    expect(snapshot.widgets.find((widget) => widget.id === "s1")?.notes).toBe("sticky notes");
  });

  it("keeps formatting on notes like the front text", () => {
    const board = boardWithSlide();
    seedNotes(board, "f1", "speaker", true);

    const notes = byId(board, "f1");
    expect(notes.notes).toBe("speaker");
    expect(notes.notesRuns?.some((run) => run.bold)).toBe(true);
  });

  it("treats empty and whitespace-only notes as absent", () => {
    const board = boardWithSlide();
    seedNotes(board, "f1", "  \n");

    const notes = byId(board, "f1");
    expect(notes.notes).toBeUndefined();
    expect(notes).not.toHaveProperty("notesRuns");
  });

  it("reads notes without the caller knowing the key", () => {
    const board = boardWithSlide();
    seedNotes(board, "f1", "plain");
    seedNotes(board, "s1", "rich", true);

    expect(board.notesOf("f1")).toBe("plain");
    expect(board.notesDeltaOf("f1")).toEqual([{ insert: "plain" }]);
    expect(board.notesOf("s1")).toBe("rich");
    expect(board.notesDeltaOf("s1")).toEqual([{ insert: "rich", attributes: { bold: true } }]);
    expect(board.notesOf("missing")).toBe("");
    expect(board.notesDeltaOf("missing")).toEqual([]);
  });

  it("removes notes and the back side with the widget", () => {
    const board = boardWithSlide();
    const back = new Y.Text();
    back.insert(0, "answer");
    board.texts.set(backTextKey("s1"), back);
    seedNotes(board, "s1", "sticky notes");
    seedNotes(board, "f1", "frame notes");

    deleteWidget(board, "s1");
    expect(board.texts.has("s1")).toBe(false);
    expect(board.texts.has(backTextKey("s1"))).toBe(false);
    expect(board.texts.has(notesTextKey("s1"))).toBe(false);
  });

  it("removes notes and the back side in the bulk delete path", () => {
    const board = boardWithSlide();
    const back = new Y.Text();
    back.insert(0, "answer");
    board.texts.set(backTextKey("s1"), back);
    seedNotes(board, "s1", "sticky notes");
    seedNotes(board, "f1", "frame notes");

    // Deleting the frame takes its child with it; both extra texts go too.
    deleteWidgets(board, ["f1"]);
    for (const id of ["f1", "s1"]) {
      expect(board.texts.has(id)).toBe(false);
      expect(board.texts.has(notesTextKey(id))).toBe(false);
    }
    expect(board.texts.has(backTextKey("s1"))).toBe(false);
  });

  it("copies and pastes notes for every kind of slide", () => {
    const board = boardWithSlide();
    seedNotes(board, "f1", "frame notes");
    seedNotes(board, "s1", "sticky notes");

    const fragment = copyFragment(board, ["f1"])!;
    expect(fragment.notes?.["f1"]?.delta).toEqual([{ insert: "frame notes" }]);
    expect(fragment.notes?.["s1"]?.delta).toEqual([{ insert: "sticky notes" }]);
    // The sticky back is still sticky-only and does not appear for the frame.
    expect(fragment.backs?.["f1"]).toBeUndefined();

    const roots = pasteFragment(
      board,
      JSON.parse(JSON.stringify(fragment)) as typeof fragment,
      { offset: { x: 40, y: 40 } },
    );
    const pastedFrame = byId(board, roots[0]!);
    const pastedChild = board
      .snapshot()
      .widgets.find((widget) => widget.parentId === pastedFrame.id)!;
    expect(pastedFrame.notes).toBe("frame notes");
    expect(pastedChild.notes).toBe("sticky notes");
  });
});

describe("setWidgetNotes (ADR-337)", () => {
  it("writes, replaces and clears notes in one transaction", () => {
    const board = boardWithSlide();
    setWidgetNotes(board, "f1", "Первый вариант");
    expect(board.notesOf("f1")).toBe("Первый вариант");
    setWidgetNotes(board, "f1", "Второй вариант");
    expect(board.notesOf("f1")).toBe("Второй вариант");
    setWidgetNotes(board, "f1", "");
    expect(board.notesOf("f1")).toBe("");
    expect(board.texts.has(notesTextKey("f1"))).toBe(false);
  });

  it("does nothing for a locked object", () => {
    const board = boardWithSlide();
    const frame = board.readWidget("f1")!;
    board.widgets.set("f1", { ...frame, locked: true });
    setWidgetNotes(board, "f1", "Не должно записаться");
    expect(board.notesOf("f1")).toBe("");
  });
});
