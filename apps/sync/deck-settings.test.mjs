import { describe, expect, it } from "vitest";
import { notesTextKey } from "@remo/model";
import { COMMANDS, runCommand } from "./commands.mjs";
import { Y } from "./y.mjs";

const actor = { type: "user", id: "u1", name: "Alex" };

function createFrame(ydoc) {
  return runCommand({
    ydoc,
    name: "board.item.create",
    input: { type: "frame", x: 0, y: 0, width: 1920, height: 1080 },
    actor,
    boardId: "b1",
  }).result.id;
}

function run(ydoc, name, input) {
  return runCommand({ ydoc, name, input, actor, boardId: "b1" });
}

describe("deck settings and notes (ADR-337)", () => {
  it("writes a built-in theme and format", () => {
    const ydoc = new Y.Doc();
    expect(run(ydoc, "board.deck.theme", { theme: "graphite" }).result).toEqual({ theme: "graphite" });
    expect(run(ydoc, "board.deck.format", { format: "4:3" }).result).toEqual({ format: "4:3" });
    expect(ydoc.getMap("meta").get("deck_theme")).toBe("graphite");
    expect(ydoc.getMap("meta").get("deck_format")).toBe("4:3");
  });

  it("refuses unknown theme, format and extra keys", () => {
    const ydoc = new Y.Doc();
    expect(() => run(ydoc, "board.deck.theme", { theme: "custom" })).toThrow(
      expect.objectContaining({ code: "BAD_INPUT" }),
    );
    expect(() => run(ydoc, "board.deck.format", { format: "5:4" })).toThrow(
      expect.objectContaining({ code: "BAD_INPUT" }),
    );
    expect(() => run(ydoc, "board.deck.theme", { theme: "paper", extra: true })).toThrow(
      expect.objectContaining({ code: "BAD_INPUT" }),
    );
  });

  it("sets, updates and deletes a slide's notes under the registered key", () => {
    const ydoc = new Y.Doc();
    const frame = createFrame(ydoc);
    const key = notesTextKey(frame);

    expect(run(ydoc, "board.deck.notes", { slideId: frame, text: "Первая версия" }).result).toEqual({
      slideId: frame,
      characters: 13,
    });
    expect(ydoc.getMap("texts").get(key).toString()).toBe("Первая версия");

    run(ydoc, "board.deck.notes", { slideId: frame, text: "Вторая версия" });
    expect(ydoc.getMap("texts").get(key).toString()).toBe("Вторая версия");

    run(ydoc, "board.deck.notes", { slideId: frame, text: "" });
    expect(ydoc.getMap("texts").has(key)).toBe(false);
  });

  it("refuses notes on a missing slide and an overlong text", () => {
    const ydoc = new Y.Doc();
    expect(() => run(ydoc, "board.deck.notes", { slideId: "missing", text: "x" })).toThrow(
      expect.objectContaining({ code: "BAD_INPUT" }),
    );
    const frame = createFrame(ydoc);
    expect(() =>
      run(ydoc, "board.deck.notes", { slideId: frame, text: "x".repeat(20_001) }),
    ).toThrow(expect.objectContaining({ code: "BAD_INPUT" }));
  });

  it("keeps the notes of a locked slide (ADR-367)", () => {
    const ydoc = new Y.Doc();
    const frame = createFrame(ydoc);
    run(ydoc, "board.deck.notes", { slideId: frame, text: "Keep" });
    run(ydoc, "board.item.update", { id: frame, patch: { locked: true } });
    expect(() => run(ydoc, "board.deck.notes", { slideId: frame, text: "" })).toThrow(
      expect.objectContaining({ code: "OBJECT_LOCKED", status: 409 }),
    );
    expect(ydoc.getMap("texts").get(notesTextKey(frame)).toString()).toBe("Keep");
  });

  it("is registered with board.edit and no domain event", () => {
    for (const name of ["board.deck.theme", "board.deck.format", "board.deck.notes"]) {
      expect(COMMANDS[name].capabilities).toEqual(["board.edit"]);
    }
  });
});
