import { describe, expect, it } from "vitest";
import { COMMANDS, runCommand } from "./commands.mjs";
import { Y } from "./y.mjs";

const actor = { type: "user", id: "u1", name: "Alex" };

function createFrame(ydoc, x = 0) {
  return runCommand({
    ydoc,
    name: "board.item.create",
    input: { type: "frame", x, y: 0, width: 1920, height: 1080, name: "Slide" },
    actor,
    boardId: "b1",
  }).result.id;
}

function setOrder(ydoc, order) {
  return runCommand({
    ydoc,
    name: "board.deck.order",
    input: { order },
    actor,
    boardId: "b1",
  });
}

function presentation(ydoc) {
  return ydoc.getArray("presentation").toArray();
}

function expectBadInput(run) {
  expect(run).toThrow(expect.objectContaining({ code: "BAD_INPUT" }));
}

describe("board.deck.order (ADR-337)", () => {
  it("is a board.edit command with no new event type", () => {
    expect(COMMANDS["board.deck.order"].capabilities).toEqual(["board.edit"]);

    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    const result = setOrder(ydoc, [a]);
    expect(result.events).toEqual([]);
  });

  it("writes the whole order and sets presentation_configured", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    const b = createFrame(ydoc, 2200);

    const result = setOrder(ydoc, [b, a]);

    expect(result.result).toEqual({ ids: [b, a] });
    expect(presentation(ydoc)).toEqual([b, a]);
    expect(ydoc.getMap("meta").get("presentation_configured")).toBe("1");
  });

  it("replaces the order instead of appending to it", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    const b = createFrame(ydoc, 2200);

    setOrder(ydoc, [a, b]);
    setOrder(ydoc, [b, a]);

    expect(presentation(ydoc)).toEqual([b, a]);
  });

  it("is idempotent for the same order", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    const b = createFrame(ydoc, 2200);

    setOrder(ydoc, [a, b]);
    setOrder(ydoc, [a, b]);

    expect(presentation(ydoc)).toEqual([a, b]);
    expect(ydoc.getMap("meta").get("presentation_configured")).toBe("1");
  });

  it("removes a slide from the deck without deleting the object", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    const b = createFrame(ydoc, 2200);

    setOrder(ydoc, [a, b]);
    setOrder(ydoc, [a]);

    expect(presentation(ydoc)).toEqual([a]);
    expect(ydoc.getMap("widgets").has(b)).toBe(true);
  });

  it("accepts any existing widget, not only a frame", () => {
    const ydoc = new Y.Doc();
    const sticky = runCommand({
      ydoc,
      name: "board.item.create",
      input: { type: "sticky_note", x: 0, y: 100, content: "Slide" },
      actor,
      boardId: "b1",
    }).result.id;

    expect(setOrder(ydoc, [sticky]).result).toEqual({ ids: [sticky] });
    expect(presentation(ydoc)).toEqual([sticky]);
  });

  it("rejects a stale order with a missing id and does not touch the document", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);
    setOrder(ydoc, [a]);

    expectBadInput(() => setOrder(ydoc, [a, "widget_missing"]));
    expect(presentation(ydoc)).toEqual([a]);
    expect(ydoc.getMap("meta").get("presentation_configured")).toBe("1");
  });

  it("rejects duplicates", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);

    expectBadInput(() => setOrder(ydoc, [a, a]));
    expect(presentation(ydoc)).toEqual([]);
    expect(ydoc.getMap("meta").get("presentation_configured")).toBeUndefined();
  });

  it("sets the flag for an explicitly empty deck", () => {
    const ydoc = new Y.Doc();
    createFrame(ydoc);

    const result = setOrder(ydoc, []);

    expect(result.result).toEqual({ ids: [] });
    expect(presentation(ydoc)).toEqual([]);
    expect(ydoc.getMap("meta").get("presentation_configured")).toBe("1");
  });

  it("rejects a non-array, non-string, duplicate or extra-key input", () => {
    const ydoc = new Y.Doc();
    const a = createFrame(ydoc);

    expectBadInput(() => setOrder(ydoc, "not-an-array"));
    expectBadInput(() => setOrder(ydoc, [1]));
    expectBadInput(() => setOrder(ydoc, [""]));
    expectBadInput(() => setOrder(ydoc, [a, a]));
    expectBadInput(() =>
      runCommand({
        ydoc,
        name: "board.deck.order",
        input: { order: [a], extra: true },
        actor,
        boardId: "b1",
      }),
    );
    expectBadInput(() =>
      runCommand({
        ydoc,
        name: "board.deck.order",
        input: {},
        actor,
        boardId: "b1",
      }),
    );
  });

  it("rejects more than 500 slides", () => {
    const ydoc = new Y.Doc();
    const order = Array.from({ length: 501 }, (_, index) => `widget_${index}`);
    expectBadInput(() => setOrder(ydoc, order));
  });
});
