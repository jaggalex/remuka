import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoardDocument, createSticky } from "@remo/doc";
import type { Widget } from "@remo/model";
import type { UploadOptions } from "./apiFiles";
import { hasOutsideStep, recordOnce, replayOutside } from "./outsideHistory";

/** Uploads and other steps beside the document, under one ⌘Z (ADR-361). */

type Call = UploadOptions & { answer: (fileId: string) => void; fail: () => void };
const calls: Call[] = [];
vi.mock("./accessSnapshot", () => ({ canEditNow: () => true }));
vi.mock("./apiFiles", () => {
  class ImageUploadError extends Error {
    constructor(readonly reason: string) { super(reason); }
  }
  return {
    ImageUploadError,
    uploadImage: (options: UploadOptions) => new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(new ImageUploadError("cancelled")));
      calls.push({
        ...options,
        answer: (id) => resolve({ id }),
        fail: () => reject(new ImageUploadError("busy")),
      });
    }),
  };
});
const { imageGesture } = await import("./imageSteps");

const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const undo = (board: BoardDocument) => { if (!replayOutside(board, false)) board.undoOnce(); };
const land = (board: BoardDocument, id: string, fileId: string, x: number) =>
  board.doc.transact(() => {
    board.widgets.set(id, { id, type: "image", x, y: 0, width: 10, height: 10, fileId } as Widget);
  }, "server");
const ids = (board: BoardDocument) => board.snapshot().widgets.map((widget) => widget.id).sort();
const at = (x: number) => ({ boardId: "r", file, at: { x, y: 0 } });

beforeEach(() => { calls.length = 0; });

describe("imageGesture", () => {
  it("makes a landed picture an ordinary step, whichever of answer and object comes first", async () => {
    for (const objectFirst of [true, false]) {
      calls.length = 0;
      const board = new BoardDocument();
      const gesture = imageGesture(board);
      const upload = gesture.upload(at(5));
      gesture.close();
      if (objectFirst) land(board, "pic", "f1", 5);
      calls[0]!.answer("f1");
      await upload;
      if (!objectFirst) land(board, "pic", "f1", 5);
      await tick();
      expect(hasOutsideStep(board, false)).toBe(false);
      expect(board.canUndo).toBe(true);
      undo(board);
      expect(ids(board)).toEqual([]);
      board.redoOnce();
      expect(ids(board)).toEqual(["pic"]);
    }
  });

  it("stops an upload instead of taking back the edit made before it", async () => {
    const board = new BoardDocument();
    const note = createSticky(board, "n1", { x: 0, y: 0 });
    const cleared = vi.fn();
    const gesture = imageGesture(board, cleared);
    const upload = gesture.upload(at(5));
    undo(board);
    await expect(upload).rejects.toMatchObject({ reason: "cancelled" });
    expect(cleared).toHaveBeenCalledOnce();
    expect(ids(board)).toEqual([note]);
    expect(hasOutsideStep(board, false)).toBe(false);
    undo(board);
    expect(ids(board)).toEqual([]);
  });

  it("aborts a cancelled request only while its bytes are still leaving", async () => {
    const board = new BoardDocument();
    const upload = imageGesture(board).upload(at(5));
    calls[0]!.onProgress?.(0.2);
    undo(board);
    await expect(upload).rejects.toMatchObject({ reason: "cancelled" });
    expect(calls[0]!.signal?.aborted).toBe(false);
    calls[0]!.onProgress?.(0.4);
    expect(calls[0]!.signal?.aborted).toBe(true);
  });

  it("lets the next ⌘Z reach the canvas after one file was cancelled by its cross", async () => {
    const board = new BoardDocument();
    createSticky(board, "note", { x: 0, y: 0 });
    const cross = new AbortController();
    const gesture = imageGesture(board);
    const upload = gesture.upload({ ...at(5), signal: cross.signal });
    gesture.close();
    cross.abort();
    await expect(upload).rejects.toMatchObject({ reason: "cancelled" });
    undo(board);
    expect(ids(board)).toEqual([]);
  });

  it("takes away a picture the server finished after the cancel", async () => {
    const board = new BoardDocument();
    const gesture = imageGesture(board);
    const upload = gesture.upload(at(5));
    calls[0]!.onProgress?.(1);
    undo(board);
    calls[0]!.onProgress?.(1);
    calls[0]!.answer("f1");
    await expect(upload).rejects.toMatchObject({ reason: "cancelled" });
    land(board, "pic", "f1", 5);
    await tick();
    expect(ids(board)).toEqual([]);
    expect(board.canUndo).toBe(false);
  });

  it("takes back a whole drop with one press while it is still arriving", async () => {
    const board = new BoardDocument();
    const gesture = imageGesture(board);
    const first = gesture.upload(at(5));
    land(board, "one", "f1", 5);
    calls[0]!.answer("f1");
    await first;
    const second = gesture.upload(at(50));
    undo(board);
    await expect(second).rejects.toMatchObject({ reason: "cancelled" });
    expect(ids(board)).toEqual([]);
    await expect(gesture.upload(at(90))).rejects.toMatchObject({ reason: "cancelled" });
  });

  it("undoes a newer edit first while a picture is on its way", async () => {
    const board = new BoardDocument();
    const gesture = imageGesture(board);
    const upload = gesture.upload(at(5));
    createSticky(board, "n2", { x: 0, y: 0 });
    undo(board);
    expect(ids(board)).toEqual([]);
    expect(calls[0]!.signal?.aborted).toBe(false);
    undo(board);
    await expect(upload).rejects.toMatchObject({ reason: "cancelled" });
  });

  it("leaves no step after a failure", async () => {
    const board = new BoardDocument();
    const gesture = imageGesture(board);
    const upload = gesture.upload(at(5));
    gesture.close();
    calls[0]!.fail();
    await expect(upload).rejects.toMatchObject({ reason: "busy" });
    expect(hasOutsideStep(board, false)).toBe(false);
  });

  it("does not claim another person's upload of the same file, nor a picture they have moved", async () => {
    const board = new BoardDocument();
    const gesture = imageGesture(board);
    const upload = gesture.upload(at(5));
    land(board, "theirs", "f1", 700);
    land(board, "mine", "f1", 5);
    land(board, "mine", "f1", 30);
    calls[0]!.answer("f1");
    await upload;
    expect(board.canUndo).toBe(false);
    expect(ids(board)).toEqual(["mine", "theirs"]);
  });

  it("returns the previous file of a replaced picture", async () => {
    const board = new BoardDocument();
    land(board, "pic", "f1", 5);
    const gesture = imageGesture(board);
    const upload = gesture.upload({ ...at(5), replaceWidgetId: "pic" });
    gesture.close();
    land(board, "pic", "f2", 5);
    calls[0]!.answer("f2");
    await upload;
    undo(board);
    expect(board.readWidget("pic")?.fileId).toBe("f1");
    board.redoOnce();
    expect(board.readWidget("pic")?.fileId).toBe("f2");
  });
});

describe("recordOnce", () => {
  it("answers one press in the order of the work and leaves the canvas alone", () => {
    const board = new BoardDocument();
    const before = createSticky(board, "n3", { x: 0, y: 0 });
    const said = vi.fn();
    recordOnce(board, said);
    const after = createSticky(board, "n4", { x: 300, y: 0 });
    undo(board);
    expect(ids(board)).toEqual([before]);
    expect(said).not.toHaveBeenCalled();
    undo(board);
    expect(said).toHaveBeenCalledOnce();
    expect(ids(board)).toEqual([before]);
    undo(board);
    expect(ids(board)).toEqual([]);
    expect(after).not.toBe(before);
  });

  it("is forgotten when it turns out nothing happened", () => {
    const board = new BoardDocument();
    recordOnce(board, vi.fn()).drop();
    expect(hasOutsideStep(board, false)).toBe(false);
  });
});
