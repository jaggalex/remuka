import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoardDocument, createSticky } from "@remo/doc";
import type { Widget } from "@remo/model";
import type { UploadOptions } from "./apiFiles";
import { hasOutsideStep, recordOnce, replayOutside } from "./outsideHistory";
import { remote } from "../../../packages/doc/src/__fixtures__/remote";

/** Uploads and other steps beside the document, under one ⌘Z (ADR-361). */

type Call = UploadOptions & { answer: (fileId: string, objectId?: string) => void; fail: () => void };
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
        answer: (id, objectId = options.replaceWidgetId ?? "pic") => resolve({ id, objectId }),
        fail: () => reject(new ImageUploadError("busy")),
      });
    }),
  };
});
const { imageGesture } = await import("./imageSteps");

const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const undo = (board: BoardDocument) => { if (!replayOutside(board, false)) board.undoOnce(); };
const image = (id: string, fileId: string, x: number) =>
  ({ id, type: "image", x, y: 0, width: 10, height: 10, fileId }) as Widget;
const land = (board: BoardDocument, id: string, fileId: string, x: number) =>
  remote(board, (widgets) => widgets.set(id, image(id, fileId, x)));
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
    calls[0]!.answer("f1", "one");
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
    calls[0]!.answer("f1", "mine");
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

describe("a picture that leaves nothing to claim", () => {
  /** ⌘Z goes straight to the edit made before: no press is spent on nothing. */
  const expectNoStep = async (board: BoardDocument, note: string) => {
    await tick();
    expect(hasOutsideStep(board, false)).toBe(false);
    expect(ids(board)).toContain(note);
    undo(board);
    expect(ids(board)).not.toContain(note);
  };
  const start = (replaceWidgetId?: string) => {
    const board = new BoardDocument();
    if (replaceWidgetId) land(board, replaceWidgetId, "f1", 5);
    const note = createSticky(board, "n", { x: 0, y: 0 });
    const gesture = imageGesture(board);
    const upload = gesture.upload({ ...at(5), replaceWidgetId });
    gesture.close();
    return { board, note, upload };
  };

  it("was replaced with the file it already had, and its own steps still work", async () => {
    const board = new BoardDocument();
    createSticky(board, "n", { x: 0, y: 0 });
    const gesture = imageGesture(board);
    const upload = gesture.upload(at(5));
    gesture.close();
    land(board, "pic", "f1", 5);
    calls[0]!.answer("f1");
    await upload;
    const again = imageGesture(board);
    const replacement = again.upload({ ...at(5), replaceWidgetId: "pic" });
    again.close();
    calls[1]!.answer("f1");
    await replacement;
    land(board, "pic", "f1", 5);
    await tick();
    undo(board);
    expect(board.readWidget("pic")).toBeNull();
    expect(ids(board)).toHaveLength(1);
    board.redoOnce();
    expect(board.readWidget("pic")?.fileId).toBe("f1");
  });

  it("was replaced with the file it already had, after another edit", async () => {
    for (const objectFirst of [true, false]) {
      calls.length = 0;
      const { board, note, upload } = start("pic");
      if (objectFirst) land(board, "pic", "f1", 5);
      calls[0]!.answer("f1");
      await upload;
      if (!objectFirst) land(board, "pic", "f1", 5);
      await expectNoStep(board, note);
    }
  });

  for (const change of ["moved", "removed"] as const) {
    for (const kind of ["created", "replaced"] as const) {
      it(`was ${kind} and arrived already ${change} by somebody`, async () => {
        for (const objectFirst of [true, false]) {
          calls.length = 0;
          const { board, note, upload } = start(kind === "replaced" ? "pic" : undefined);
          const arrive = () => remote(board, (widgets) => {
            widgets.set("pic", image("pic", "f2", 5));
            if (change === "moved") widgets.set("pic", image("pic", "f2", 80));
            else widgets.delete("pic");
          });
          if (objectFirst) arrive();
          calls[0]!.answer("f2");
          await upload;
          if (!objectFirst) arrive();
          await expectNoStep(board, note);
          expect(board.readWidget("pic")?.x).toBe(change === "moved" ? 80 : undefined);
        }
      });
    }
  }

  it("never showed up: ⌘Z is given back after a while", async () => {
    vi.useFakeTimers();
    try {
      const { board, upload } = start();
      calls[0]!.answer("f1");
      await upload;
      expect(hasOutsideStep(board, false)).toBe(true);
      vi.advanceTimersByTime(15_000);
      expect(hasOutsideStep(board, false)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("does not reach past a drop whose landed picture somebody has moved", async () => {
  const board = new BoardDocument();
  const note = createSticky(board, "n", { x: 0, y: 0 });
  const gesture = imageGesture(board);
  const first = gesture.upload(at(5));
  land(board, "one", "f1", 5);
  calls[0]!.answer("f1", "one");
  await first;
  const second = gesture.upload(at(50));
  remote(board, (widgets) => widgets.set("one", image("one", "f1", 70)));
  undo(board);
  await expect(second).rejects.toMatchObject({ reason: "cancelled" });
  expect(ids(board)).toEqual([note, "one"].sort());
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

  it("answers once for several comments in a row, and not across an edit", () => {
    const board = new BoardDocument();
    const first = createSticky(board, "n5", { x: 0, y: 0 });
    const [early, middle, late] = [vi.fn(), vi.fn(), vi.fn()];
    recordOnce(board, early, true);
    createSticky(board, "n6", { x: 300, y: 0 });
    recordOnce(board, middle, true);
    recordOnce(board, late, true);
    undo(board);
    expect([early, middle, late].map((said) => said.mock.calls.length)).toEqual([0, 0, 1]);
    undo(board);
    expect(ids(board)).toEqual([first]);
    undo(board);
    expect(early).toHaveBeenCalledOnce();
    expect(ids(board)).toEqual([first]);
    undo(board);
    expect(ids(board)).toEqual([]);
  });

  it("is forgotten when it turns out nothing happened", () => {
    const board = new BoardDocument();
    recordOnce(board, vi.fn()).drop();
    expect(hasOutsideStep(board, false)).toBe(false);
  });
});
