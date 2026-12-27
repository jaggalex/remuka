import { describe, expect, it, vi } from "vitest";
import { BoardDocument, createWidget, styleSnapshotOf, type StyleSnapshot } from "@remo/doc";
import type { Widget } from "@remo/model";
import { buildBoardMenu } from "./boardMenu";
import { buildSearchRows } from "./commandSearch";
import { commandById, commandForShortcut, commandRefusal, COMMANDS, shortcutRefusal, type ChromeContext, type CommandContext } from "./commands";
import { lockLine, selectedWidgets } from "./commandRefusal";
import type { MenuItem } from "./ContextMenu";

/** One answer to "can this run, and why not" for every surface (ADR-367). */

const base = (id: string, type: Widget["type"] = "sticky_note", extra: Partial<Widget> = {}): Widget =>
  ({ id, type, parentId: null, x: 0, y: 0, width: 160, height: 120, style: { fillColor: "#f4e0a8" }, ...extra }) as Widget;
const locked = (id: string, type: Widget["type"] = "sticky_note", extra: Partial<Widget> = {}) =>
  base(id, type, { locked: true, lockedBy: "a", ...extra });

function contextWith(widgets: Widget[], extra: Partial<CommandContext> = {}): CommandContext {
  const board = new BoardDocument();
  for (const widget of widgets) createWidget(board, widget);
  for (const widget of widgets) board.widgets.set(widget.id, widget);
  const state = { style: null as StyleSnapshot | null };
  return {
    board,
    widgets,
    ids: widgets.map((widget) => widget.id),
    copy: vi.fn(),
    cut: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    select: vi.fn(),
    info: vi.fn(),
    copyLink: vi.fn(),
    connect: vi.fn(),
    styleClipboard: { get: () => state.style, set: (next) => void (state.style = next) },
    actor: { id: "a", name: "Ann" },
    canManage: false,
    refuseUnlock: vi.fn(),
    t: (key) => key,
    ...extra,
  };
}

const refusal = (id: string, ctx: CommandContext) => commandRefusal(commandById(id)!, ctx);
const WRITES = ["cut", "delete", "clearContent", "editText", "colour", "rotate90", "resetRotation"];

describe("commandRefusal", () => {
  it("names the lock when everything selected is locked, and leaves what a lock allows", () => {
    const ctx = contextWith([locked("n")]);
    for (const id of WRITES) expect(refusal(id, ctx), id).toBe("search.locked");
    for (const id of ["copy", "copyLink", "copyStyle", "duplicate", "front", "lock", "properties"]) {
      expect(refusal(id, ctx), id).toBeNull();
    }
  });

  it("stays available for a mixed selection: the unlocked half takes the command", () => {
    const ctx = contextWith([locked("a"), base("b")]);
    for (const id of ["cut", "delete", "clearContent", "colour"]) expect(refusal(id, ctx), id).toBeNull();
  });

  it("lets a reader only read, locked or not", () => {
    for (const widget of [base("n"), locked("n")]) {
      const ctx = contextWith([widget], { blocked: "iam.readOnly" });
      const allowed = COMMANDS.filter((command) => command.surfaces.includes("menu") && !commandRefusal(command, ctx));
      expect(allowed.map((command) => command.id).sort()).toEqual(["copy", "copyLink", "copyStyle", "info", "properties"]);
      expect(refusal("lock", ctx)).toBe("iam.readOnly");
    }
  });

  it("takes a style from any kind that has one, a line included", () => {
    const image = contextWith([base("i", "image")]);
    expect(refusal("copyStyle", image)).toBe("search.noStyle");
    expect(refusal("pasteStyle", image)).toBe("search.noPasteStyle");
    const note = contextWith([base("n")]);
    expect(refusal("pasteStyle", note)).toBe("search.copyStyleFirst");
    const line = contextWith([base("l", "connector"), base("n")]);
    note.styleClipboard.set(styleSnapshotOf(line.board, "l")!);
    expect(refusal("pasteStyle", note)).toBeNull();
    note.styleClipboard.set(styleSnapshotOf(line.board, "n")!);
    expect(refusal("pasteStyle", note)).toBeNull();
  });

  it("connects one object or two, and says so for three", () => {
    expect(refusal("connect", contextWith([base("a")]))).toBeNull();
    expect(refusal("connect", contextWith([base("a"), locked("b")]))).toBeNull();
    expect(refusal("connect", contextWith([base("a"), base("b"), base("c")]))).toBe("inspector.connectHint");
    expect(refusal("connect", contextWith([base("a"), base("l", "connector")]))).toBe("inspector.connectHint");
  });
});

describe("every surface gives that answer", () => {
  const press = { key: "Delete", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

  it("keys: a locked selection is explained, a mixed one is deleted", () => {
    const all = contextWith([locked("a")]);
    expect(commandForShortcut(press, all)).toBeNull();
    expect(shortcutRefusal(press, all)).toBe("search.locked");
    const mixed = contextWith([locked("a"), base("b")]);
    expect(commandForShortcut(press, mixed)?.id).toBe("delete");
    expect(shortcutRefusal(press, mixed)).toBeNull();
  });

  const menuOf = (ctx: CommandContext, writeBlocked = false) =>
    buildBoardMenu({
      target: { kind: "selection", ids: [...ctx.ids] },
      point: { x: 0, y: 0, world: { x: 0, y: 0 } },
      board: ctx.board,
      kanbanStates: {},
      commandContext: ctx,
      writeBlocked,
      copyIds: async () => true,
      duplicateIds: () => undefined,
      pasteSelection: async () => undefined,
      count: (_key, n) => String(n),
      t: (key: string) => key,
    }).menu!;
  const flat = (rows: MenuItem[]): MenuItem[] =>
    rows.flatMap((row) => [row, ...flat(row.iconRow ?? []), ...flat(row.submenu?.groups.flat() ?? [])]);

  it("menu: one line says why, and each refused row carries it", () => {
    const menu = menuOf(contextWith([locked("n")]));
    expect(menu.note).toBe("search.locked");
    const rows = flat(menu.groups.flat());
    for (const id of ["cut", "delete", "editText"]) {
      const row = rows.find((entry) => entry.commandId === id)!;
      expect([row.disabled, row.reason], id).toEqual([true, "search.locked"]);
    }
    expect(rows.find((entry) => entry.commandId === "lock")!.disabled).toBe(false);
    expect(menuOf(contextWith([locked("a"), base("b")])).note).toBeUndefined();
  });

  it("menu: somebody else's lock names who can release it", () => {
    const ctx = contextWith([locked("n", "sticky_note", { lockedBy: "b", lockedByName: "Bo" })]);
    expect(menuOf(ctx).note).toBe("lock.refused");
    expect(lockLine(selectedWidgets(ctx), { ...ctx, canManage: true }, (key) => key)).toBe("search.locked");
  });

  it("menu: two pictures have neither a text nor a style submenu", () => {
    const labels = menuOf(contextWith([base("a", "image"), base("b", "image")])).groups.flat().map((row) => row.label);
    expect(labels).not.toContain("menu.group.text");
    expect(labels).not.toContain("menu.group.style");
    const notes = menuOf(contextWith([base("a"), base("b")])).groups.flat().map((row) => row.label);
    expect(notes).toEqual(expect.arrayContaining(["menu.group.text", "menu.group.style"]));
  });

  it("search: the row stays and says the same words", () => {
    const chrome = { can: {}, run: vi.fn() } as unknown as ChromeContext;
    const reasons = Object.fromEntries(buildSearchRows(contextWith([locked("n")]), chrome).map((row) => [row.id, row.reason]));
    expect(reasons.delete).toBe("search.locked");
    expect(reasons.lock).toBeUndefined();
    const reader = buildSearchRows(contextWith([base("n")], { blocked: "iam.readOnly" }), chrome);
    expect(reader.find((row) => row.id === "delete")!.reason).toBe("iam.readOnly");
  });
});

describe("what cannot be copied says so on every surface (ADR-373)", () => {
  const COPYING = ["copy", "cut", "duplicate"];
  const key = (letter: string) => ({ key: letter, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false });
  const line = (id: string) => base(id, "connector", { start: { item: "a" }, end: { item: "b" } });

  it("refuses lines and timers alone, and takes any selection with something else in it", () => {
    const cases: Array<[Widget[], string | null]> = [
      [[line("l")], "copy.lineAlone"],
      [[line("l"), line("m")], "copy.lineAlone"],
      [[base("t", "timer")], "copy.timerOnly"],
      [[base("t", "timer"), line("l")], "copy.timerOnly"],
      [[base("t", "timer"), base("n")], null],
      [[line("l"), base("n")], null],
      [[base("f", "frame")], null],
    ];
    for (const [selected, reason] of cases) {
      const ctx = contextWith(selected);
      for (const id of COPYING) expect(refusal(id, ctx), `${id}: ${selected.map((w) => w.type)}`).toBe(reason);
      for (const letter of ["c", "x", "d"]) {
        expect(commandForShortcut(key(letter), ctx) === null, letter).toBe(reason !== null);
        expect(shortcutRefusal(key(letter), ctx)).toBe(reason);
      }
    }
    expect(refusal("copy", contextWith([]))).toBe("search.needSelection");
  });

  it("copies the rest of a group the timer belongs to", () => {
    const ctx = contextWith([base("t", "timer", { groupId: "g" }), base("n", "sticky_note", { groupId: "g" })]);
    expect(refusal("copy", { ...ctx, ids: ["t"] })).toBeNull();
  });

  it("tells a reader about the timer too: copying is theirs", () => {
    const ctx = contextWith([base("t", "timer")], { blocked: "iam.readOnly" });
    expect(refusal("copy", ctx)).toBe("copy.timerOnly");
    expect(refusal("cut", ctx)).toBe("iam.readOnly");
  });
});
