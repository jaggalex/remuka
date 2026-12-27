import { describe, expect, it, vi } from "vitest";
import { BoardDocument, createWidget, setLocked } from "@remo/doc";
import type { Widget } from "@remo/model";
import { buildSearchRows } from "./commandSearch";
import { commandById, commandForShortcut, commandRefusal, commandsOnKey, runCommand, shortcutLabel, type CommandContext } from "./commands";

/** Layer order and «Nudge» as every surface asks for them (ADR-378). */

const at = (id: string, x: number, extra: Partial<Widget> = {}): Widget =>
  ({ id, type: "sticky_note", parentId: null, x, y: 0, width: 100, height: 100, style: {}, ...extra }) as Widget;

function room(...widgets: Widget[]) {
  const board = new BoardDocument();
  for (const widget of widgets) createWidget(board, widget);
  const ctx = (...ids: string[]) =>
    ({
      board, widgets: board.snapshot().widgets, ids, copy: vi.fn(), cut: vi.fn(), paste: vi.fn(), duplicate: vi.fn(),
      select: vi.fn(), info: vi.fn(), styleClipboard: { get: () => null, set: vi.fn() },
      actor: { id: "a", name: "Ann" }, canManage: false, refuseUnlock: vi.fn(),
    }) as CommandContext;
  return { board, ctx, x: (id: string) => board.readWidget(id)!.x };
}
const LAYERS = ["front", "forward", "backward", "back"];
const refusal = (id: string, ctx: CommandContext) => commandRefusal(commandById(id)!, ctx);
const press = (key: string, code: string, shiftKey = false) => ({ key, code, metaKey: true, ctrlKey: false, shiftKey, altKey: false });

describe("layer keys (UX-068)", () => {
  it("answer to the place of the key in both layouts, with Shift and without", () => {
    const { ctx } = room(at("a", 0), at("b", 20), at("c", 40));
    const found = (event: ReturnType<typeof press>) => commandForShortcut(event, ctx("b"))?.id;
    for (const key of ["]", "ъ"]) expect(found(press(key, "BracketRight")), key).toBe("forward");
    for (const key of ["}", "Ъ"]) expect(found(press(key, "BracketRight", true)), key).toBe("front");
    for (const key of ["[", "х"]) expect(found(press(key, "BracketLeft")), key).toBe("backward");
    for (const key of ["{", "Х"]) expect(found(press(key, "BracketLeft", true)), key).toBe("back");
    // Another key that types the sign, and an event that names no place.
    expect(found(press("]", "Digit9"))).toBeUndefined();
    expect(found(press("]", "", true))).toBe("front");
    expect(LAYERS.map((id) => shortcutLabel(commandById(id)!.shortcut!))).toEqual(["⇧⌘]", "⌘]", "⌘[", "⇧⌘["]);
  });
});

describe("a step with nothing to pass (UX-028)", () => {
  it("is off with its reason, and stays on for a locked object that has one", () => {
    const { board, ctx } = room(at("a", 0), at("far", 900), at("b", 40));
    setLocked(board, ["a", "b"], true);
    expect(refusal("forward", ctx("a"))).toBeNull();
    expect(refusal("backward", ctx("a"))).toBe("layers.bottom");
    expect(refusal("forward", ctx("b"))).toBe("layers.top");
    expect(refusal("forward", ctx("far"))).toBe("layers.top");
    expect(refusal("forward", { ...ctx("b"), blocked: "iam.readOnly" })).toBe("iam.readOnly");
    expect(refusal("forward", ctx())).toBe("search.needSelection");
  });
});

describe("cards have no layers (UX-072)", () => {
  it("offers nothing for cards alone, and orders the other objects of a mixed selection", () => {
    const { ctx } = room(at("k", 0, { type: "kanban" }), at("card", 0, { type: "card", parentId: "k" }), at("n", 0));
    const rows = (...ids: string[]) => buildSearchRows(ctx(...ids), { can: {}, run: vi.fn() }).map((row) => row.id);
    expect(rows("card").filter((id) => LAYERS.includes(id))).toEqual([]);
    expect(rows("card", "n").filter((id) => LAYERS.includes(id))).toEqual(LAYERS);
    expect(rows().filter((id) => LAYERS.includes(id))).toEqual(LAYERS);
    for (const id of LAYERS) expect(refusal(id, ctx("card")), id).toBe("layers.card");
    // The key is known, so the room can keep it from the browser, but it runs nothing.
    expect(commandsOnKey(press("]", "BracketRight")).map((command) => command.id)).toEqual(["forward"]);
    expect(commandForShortcut(press("]", "BracketRight"), ctx("card"))).toBeNull();
    expect(refusal("back", ctx("card", "n"))).toBeNull();
  });
});

describe("«Nudge» (UX-081)", () => {
  const nudge = (ctx: CommandContext) => runCommand(commandById("nudge")!, ctx, "panel");
  const frame = at("f", 0, { type: "frame", width: 400, height: 400 });

  it("moves an object inside its frame in one undo step, and lets go of it past the border", () => {
    const { board, ctx, x } = room(frame, at("n", 120, { parentId: "f" }));
    nudge(ctx("n"));
    nudge(ctx("n"));
    expect([x("n"), board.readWidget("n")!.parentId]).toEqual([200, "f"]);
    // The centre leaves the frame, exactly as when it is dragged out.
    nudge(ctx("n"));
    expect([x("n"), board.readWidget("n")!.parentId]).toEqual([240, null]);
    expect(x("f")).toBe(0);
    board.undoOnce();
    expect([x("n"), board.readWidget("n")!.parentId]).toEqual([200, "f"]);
  });

  it("moves a frame with its contents once, whatever else is selected", () => {
    const { board, ctx, x } = room(frame, at("n", 120, { parentId: "f" }), at("free", 900));
    setLocked(board, ["free"], true);
    nudge(ctx("n", "f", "free"));
    expect([x("f"), x("n"), x("free")]).toEqual([40, 160, 940]);
    expect(board.readWidget("n")!.parentId).toBe("f");
  });

  it("is off for a line and for a card, and leaves them out of a mixed selection", () => {
    const line = at("l", 0, { type: "connector", start: { item: "a" }, end: { item: "b" } });
    const { ctx, x } = room(at("a", 0), at("b", 500), line, at("k", 900, { type: "kanban" }), at("card", 0, { type: "card", parentId: "k" }));
    expect(refusal("nudge", ctx("l"))).toBe("nudge.line");
    expect(refusal("nudge", ctx("card"))).toBe("nudge.card");
    nudge(ctx("l", "a"));
    expect([x("l"), x("a"), x("b")]).toEqual([0, 40, 500]);
  });
});
