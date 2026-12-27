import { describe, expect, it, vi } from "vitest";
import { BoardDocument, createWidget, type StyleSnapshot } from "@remo/doc";
import { CHROME_CONTROL_IDS } from "@remo/metrics";
import { paintOrder, type Widget, type WidgetType } from "@remo/model";
import { roomMenuRows } from "./topbar/registryItems";
import {
  CHROME_COMMANDS,
  COMMANDS,
  chromeCommandsFor,
  commandById,
  commandForShortcut,
  commandGroup,
  commandsFor,
  isGroupable,
  menuCommands,
  reactionCommands,
  registryCommand,
  runCommand,
  selectionHasGroup,
  shortcutLabel,
  type ChromeContext,
  type CommandContext,
  type CommandIntent,
} from "./commands";
import { reactionOf } from "./reactions";

/**
 * The command list is the single answer to "what can be done with this selection"
 * (ADR-050). These tests pin the answers that used to live in three places — the
 * context menu, the keyboard handler and the right panel.
 */

function boardWith(types: WidgetType[], step = 220): BoardDocument {
  const board = new BoardDocument();
  types.forEach((type, index) => {
    const widget: Widget = {
      id: `w${index}`,
      type,
      parentId: null,
      x: index * step,
      y: 0,
      width: 100,
      height: 100,
      style: { fillColor: "#ffdd33" },
    };
    createWidget(board, widget);
  });
  return board;
}

function contextFor(board: BoardDocument, ids?: string[]): CommandContext {
  const state = { ids: ids ?? [...board.widgets.keys()], style: null as StyleSnapshot | null };
  return {
    board,
    widgets: [...board.widgets.values()],
    ids: state.ids,
    copy: vi.fn(),
    cut: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    select: (next) => {
      state.ids = next;
    },
    info: vi.fn(),
    styleClipboard: {
      get: () => state.style,
      set: (snapshot) => {
        state.style = snapshot;
      },
    },
    actor: { id: "user-a", name: "Ann" },
    canManage: false,
    refuseUnlock: () => undefined,
  };
}

const key = (k: string, options: { mod?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key: k,
  metaKey: Boolean(options.mod),
  ctrlKey: false,
  shiftKey: Boolean(options.shift),
  altKey: Boolean(options.alt),
});

describe("the command list", () => {
  it("offers the object actions in registry order", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const ids = commandsFor("menu", contextFor(board)).map((command) => command.id);
    expect(ids).toEqual([
      "editText",
      "colour",
      "shadow",
      "copy",
      "paste",
      "cut",
      "duplicate",
      "copyLink",
      "copyStyle",
      "pasteStyle",
      "clearContent",
      "rotate90",
      "resetRotation",
      "info",
      "front",
      "forward",
      "backward",
      "back",
      "lock",
      "unlockAll",
      "tidy",
      "group",
      "ungroup",
      "frame.cover",
      "frame.toTable",
      "frame.toFree",
      "image.naturalSize",
      "image.downloadOriginal",
      "properties",
      "delete",
      "text.size",
      "text.align",
      "text.colour",
      "sticky.peek",
      "select.many",
      "kanban.card.color",
      "kanban.column.add",
      "kanban.lane.add",
    ]);
  });

  it("keeps the panel to the actions a panel can show", () => {
    const board = boardWith(["sticky_note"]);
    const ids = commandsFor("panel", contextFor(board)).map((command) => command.id);
    expect(ids).not.toContain("pasteStyle");
    expect(ids).toContain("copy");
    expect(ids).toContain("lock");
  });

  it("enables group for two roots and disables it for one", () => {
    const two = boardWith(["sticky_note", "sticky_note"]);
    const one = boardWith(["sticky_note"]);
    expect(isGroupable(contextFor(two))).toBe(true);
    expect(isGroupable(contextFor(one))).toBe(false);
    // A card is not groupable, so two cards are not a group either.
    const cards = boardWith(["card", "card"]);
    expect(isGroupable(contextFor(cards))).toBe(false);
  });

  it("turns Lock into Unlock for a locked selection", () => {
    const board = boardWith(["sticky_note"]);
    const ctx = contextFor(board);
    const lock = commandById("lock")!;
    expect(lock.label(ctx)).toBe("menu.lock");

    lock.run!(ctx);
    expect(board.widgets.get("w0")!.locked).toBe(true);

    const after = contextFor(board);
    expect(lock.label(after)).toBe("menu.unlock");
    lock.run!(after);
    expect(board.widgets.get("w0")!.locked).toBeUndefined();
  });

  it("records the author and refuses another editor's unlock", () => {
    const board = boardWith(["sticky_note"]);
    const lock = commandById("lock")!;
    lock.run!(contextFor(board));
    expect(board.widgets.get("w0")!.lockedBy).toBe("user-a");
    expect(board.widgets.get("w0")!.lockedByName).toBe("Ann");

    const refused = vi.fn();
    const other = { ...contextFor(board), actor: { id: "user-b", name: "Bob" }, refuseUnlock: refused };
    lock.run!(other);
    expect(refused).toHaveBeenCalledWith("Ann");
    expect(board.widgets.get("w0")!.locked).toBe(true);

    // The author may unlock it; the author fields go with the lock.
    lock.run!(contextFor(board));
    expect(board.widgets.get("w0")!.locked).toBeUndefined();
    expect(board.widgets.get("w0")!.lockedBy).toBeUndefined();
  });

  it("lets a board manager release somebody else's lock", () => {
    const board = boardWith(["sticky_note"]);
    const lock = commandById("lock")!;
    lock.run!(contextFor(board));

    const manager = { ...contextFor(board), actor: { id: "user-b", name: "Bob" }, canManage: true };
    lock.run!(manager);
    expect(board.widgets.get("w0")!.locked).toBeUndefined();
  });

  it("unlocks every lock the caller may release", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const lock = commandById("lock")!;
    lock.run!(contextFor(board, ["w0"]));
    lock.run!({ ...contextFor(board, ["w1"]), actor: { id: "user-b", name: "Bob" } });

    const before = contextFor(board);
    const unlockAll = commandById("unlockAll")!;
    expect(unlockAll.enabled(before)).toBe(true);
    unlockAll.run!(before);
    // Only Ann's lock is gone; Bob's still belongs to Bob.
    expect(board.widgets.get("w0")!.locked).toBeUndefined();
    expect(board.widgets.get("w1")!.lockedBy).toBe("user-b");
  });

  it("deletes the selection and clears it", () => {
    const board = boardWith(["sticky_note", "text"]);
    const ctx = contextFor(board);
    const cleared = vi.fn();
    commandById("delete")!.run!({ ...ctx, select: cleared });
    expect(board.widgets.size).toBe(0);
    expect(cleared).toHaveBeenCalledWith([]);
  });

  it("moves a selection one layer and stops at the end", () => {
    // A step passes an object that covers the selected one (ADR-378), so they overlap.
    const board = boardWith(["shape", "sticky_note"], 50);
    const ctx = contextFor(board, ["w0"]);
    const order = () => paintOrder([...board.widgets.values()]).map((widget) => widget.id);

    expect(order()).toEqual(["w0", "w1"]);
    commandById("forward")!.run!(ctx);
    expect(order()).toEqual(["w1", "w0"]);

    // Already on top: another step changes nothing.
    commandById("forward")!.run!(contextFor(board, ["w0"]));
    expect(order()).toEqual(["w1", "w0"]);
  });

  it("copies a look and pastes it, but not onto a locked object", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    // One clipboard for the whole scenario, like the app's ref.
    const style: { current: StyleSnapshot | null } = { current: null };
    const ctx = (ids: string[]): CommandContext => ({
      ...contextFor(board, ids),
      styleClipboard: {
        get: () => style.current,
        set: (snapshot) => {
          style.current = snapshot;
        },
      },
    });

    board.widgets.set("w0", {
      ...board.widgets.get("w0")!,
      style: { fillColor: "#1a1a1a" },
    });
    commandById("copyStyle")!.run!(ctx(["w0"]));
    expect(commandById("pasteStyle")!.enabled(ctx(["w1"]))).toBe(true);

    // A locked target keeps its own fill.
    commandById("lock")!.run!(ctx(["w1"]));
    commandById("pasteStyle")!.run!(ctx(["w1"]));
    expect(board.widgets.get("w1")!.style?.fillColor).toBe("#ffdd33");

    commandById("lock")!.run!(ctx(["w1"]));
    commandById("pasteStyle")!.run!(ctx(["w1"]));
    expect(board.widgets.get("w1")!.style?.fillColor).toBe("#1a1a1a");
  });
});

describe("shortcuts", () => {
  it("maps the platform keys to the same commands the menu shows", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const ctx = contextFor(board);
    // A layer step needs an object that covers the selected one (ADR-378).
    const pile = boardWith(["sticky_note", "sticky_note", "sticky_note"], 50);
    const middle = contextFor(pile, ["w1"]);
    expect(commandForShortcut(key("c", { mod: true }), ctx)?.id).toBe("copy");
    expect(commandForShortcut(key("x", { mod: true }), ctx)?.id).toBe("cut");
    expect(commandForShortcut(key("d", { mod: true }), ctx)?.id).toBe("duplicate");
    expect(commandForShortcut(key("]", { mod: true }), middle)?.id).toBe("forward");
    expect(commandForShortcut(key("]", { mod: true, shift: true }), ctx)?.id).toBe("front");
    expect(commandForShortcut(key("[", { mod: true }), middle)?.id).toBe("backward");
    expect(commandForShortcut(key("[", { mod: true, shift: true }), ctx)?.id).toBe("back");
    expect(commandForShortcut(key("l", { mod: true, shift: true }), ctx)?.id).toBe("lock");
    expect(commandForShortcut(key("g", { mod: true }), ctx)?.id).toBe("group");
    expect(commandForShortcut(key("g", { mod: true, shift: true }), ctx)?.id).toBe("ungroup");
    expect(commandForShortcut(key("Delete"), ctx)?.id).toBe("delete");
    expect(commandForShortcut(key("Backspace"), ctx)?.id).toBe("delete");
  });

  it("leaves a key to the browser when the command has nothing to do", () => {
    const board = boardWith(["sticky_note"]);
    const empty = contextFor(board, []);
    // Copy with nothing selected must fall through to the browser's own copy.
    expect(commandForShortcut(key("c", { mod: true }), empty)).toBeNull();
    expect(commandForShortcut(key("Delete"), empty)).toBeNull();
    // Grouping claims the key even when it would do nothing, so the browser's
    // "find next" never opens by accident.
    expect(commandForShortcut(key("g", { mod: true }), contextFor(board))?.id).toBe("group");
  });
});

/**
 * The chrome half of the registry (ADR-266 §1.1, T5 acceptance).
 *
 * Every row of every header menu has to be a command here: that is what keeps the
 * menu and the future ⌘K search from drifting. The checks run over the registry, not
 * over a component, so adding a menu row by hand fails before a browser opens.
 */
describe("the chrome registry", () => {
  const allOn: ChromeContext = {
    can: {
      rename: true,
      export: true,
      import: true,
      duplicate: true,
      delete: true,
      access: true,
      externalAgent: true,
      facilitate: true,
      agents: true,
      askAgents: true,
      apps: true,
      signedIn: true,
      support: true,
      templates: true,
      docs: true,
    },
    run: vi.fn(),
  };

  it("has one id per command, a title and RU/EN synonyms", () => {
    const ids = CHROME_COMMANDS.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const command of CHROME_COMMANDS) {
      expect(command.title, command.id).toBeTruthy();
      expect(command.synonyms.ru.length, `${command.id} ru`).toBeGreaterThan(0);
      expect(command.synonyms.en.length, `${command.id} en`).toBeGreaterThan(0);
      // Canvas creation rows live in the rail and the search, not in a header menu;
      // the deck toggle is a palette/rail command too (ADR-337 amendment).
      if (command.intent === "canvas" || command.intent === "deck") {
        expect(command.surfaces, command.id).toEqual(["palette"]);
      } else if (command.id === "account.allRooms") {
        // The palette exposes the same destination once via home.open.
        expect(command.surfaces).toEqual(["header"]);
      } else {
        expect(command.surfaces, command.id).toContain("header");
        expect(command.surfaces, command.id).toContain("palette");
      }
    }
  });

  it("measures exactly the closed control list", () => {
    // The registry, the sender and the Pulse aggregate read one list (ADR-294). A new
    // menu row that is not in `CHROME_CONTROLS` would be invisible to the rule; a list
    // entry without a row would be a control that cannot be pressed.
    const registered = CHROME_COMMANDS
      .filter((command) => !command.id.startsWith("run.reaction."))
      .map((command) => command.id)
      .sort();
    expect([...CHROME_CONTROL_IDS].sort()).toEqual(registered);
  });

  it("builds each intent menu from registry entries only", () => {
    const intents: CommandIntent[] = ["room", "run", "agent", "account", "help"];
    for (const intent of intents) {
      const menu = menuCommands([intent], allOn);
      expect(menu.length, intent).toBeGreaterThan(0);
      for (const command of menu) {
        expect(registryCommand(command.id), `${intent}: ${command.id}`).toBe(command);
        expect(command.intent, command.id).toBe(intent);
      }
    }
  });

  it("keeps a menu group at seven rows and puts danger last", () => {
    const menu = menuCommands(["room"], allOn);
    const groups = new Map<string, number>();
    for (const command of menu) {
      const group = commandGroup(command);
      groups.set(group, (groups.get(group) ?? 0) + 1);
    }
    for (const [group, count] of groups) expect(count, group).toBeLessThanOrEqual(7);
    expect(commandGroup(menu[menu.length - 1]!)).toBe("danger");
    expect(menu[menu.length - 1]!.danger).toBe(true);
  });

  it("offers every chrome command the account menu needs, and the reactions", () => {
    const account = menuCommands(["account", "help"], allOn);
    const ids = account.map((command) => command.id);
    expect(ids.indexOf("account.org")).toBeGreaterThan(-1);
    expect(ids.indexOf("account.org")).toBeLessThan(ids.indexOf("account.theme.light"));
    expect(ids.indexOf("account.lang.en")).toBeLessThan(ids.indexOf("account.motion.calm"));
    expect(account.find((command) => command.id === "account.help")?.title).toBe("account.helpShortcuts");
    for (const id of [
      "account.allRooms",
      "account.theme.light",
      "account.theme.dark",
      "account.theme.system",
      "account.motion.calm",
      "account.lang.ru",
      "account.lang.en",
      "account.help",
      "help.resetHints",
      "account.delete",
      "account.signOut",
    ]) {
      expect(ids, id).toContain(id);
    }
    expect(reactionCommands().map((command) => command.id)).toContain("run.reaction.clap");
    expect(chromeCommandsFor("account").every((command) => command.surfaces.includes("header"))).toBe(
      true,
    );
  });

  it("hides an unavailable row only when the command asks for it", () => {
    const nothing: ChromeContext = { can: {}, run: vi.fn() };
    const account = menuCommands(["account"], nothing);
    expect(account.map((command) => command.id)).not.toContain("account.sessions");
    // A row that stays is disabled and says why.
    const room = menuCommands(["room"], nothing);
    const trash = room.find((command) => command.id === "room.trash");
    expect(trash).toBeUndefined();
    const app = room.find((command) => command.id === "room.apps");
    expect(app).toBeUndefined();
  });

  it("partitions each room command once and keeps its permission policy at either level", () => {
    const can: ChromeContext["can"] = { rename: true, access: true, externalAgent: true, export: true, import: true,
      duplicate: true, delete: true, templates: true, apps: true, manage: true };
    for (const abilities of [can, {}]) {
      const ctx = { can: abilities, run: vi.fn() };
      const rows = roomMenuRows(ctx, key => key, "Comments: 3 new", true,
        { png: !!abilities.export, pdf: !!abilities.export, backup: !!abilities.import });
      const ids = (group: typeof rows.more) => group.flatMap(item => "commandId" in item ? [item.commandId] : []);
      // The external agent now lives in «Настройки комнаты» (T329): its command stays in
      // the palette and is dispatched from that dialog, so it is no menu row at all.
      expect(Object.values(rows).flatMap(ids).sort()).toEqual(
        menuCommands(["room"], ctx).map(c => c.id).filter(id => id !== "room.externalAgent").sort());
      expect(ids(rows.propertiesAccess)).toEqual([
        "room.properties", "room.access", ...("manage" in abilities ? ["room.roomSettings"] : []),
      ]);
      expect(Object.values(rows).flatMap(ids)).not.toContain("room.externalAgent");
      const access = rows.propertiesAccess.find(item => "commandId" in item && item.commandId === "room.access");
      expect(access).toMatchObject({ disabled: !("access" in abilities) });
      expect(ids(rows.document)).toEqual(
        "export" in abilities
          ? ["room.export", "room.copyLink", "room.versions"]
          : ["room.copyLink", "room.versions"]);
      expect(ids(rows.trash)).toEqual("delete" in abilities ? ["room.trash"] : []);
      expect(rows.more).toContainEqual(expect.objectContaining({ commandId: "room.replace", disabled: !("rename" in abilities), danger: true }));
      expect(rows.more).toContainEqual(expect.objectContaining({ commandId: "header.comments", label: "Comments: 3 new", checked: true }));
    }
  });

  it.each([
    [{ png: true, pdf: true, backup: true }, "PNG · PDF · backup"],
    [{ png: true, pdf: false, backup: false }, "PNG"],
    [{ png: true, pdf: false, backup: true }, "PNG · backup"],
    [{ png: false, pdf: false, backup: true }, "backup"],
  ] as const)("advertises only the room's available download formats", (formats, expected) => {
    const rows = roomMenuRows({ can: { export: true }, run: vi.fn() },
      (key, vars) => key === "board.menuExport" ? String(vars?.formats) : key === "board.menuBackup" ? "backup" : key,
      undefined, false, formats);
    expect(rows.document).toContainEqual(expect.objectContaining({ commandId: "room.export", label: expected }));
  });

  it("offers the guide's row only when the installation has a guide (ADR-284)", () => {
    const ids = (can: ChromeContext["can"]) =>
      menuCommands(["account"], { can, run: vi.fn() }).map((command) => command.id);
    expect(ids({ docs: true })).toContain("account.docs");
    // `docs.origin: null` is a self-host without documentation: no row, not a dead one.
    expect(ids({})).not.toContain("account.docs");
  });
});

describe("the properties panel is an explicit command (ADR-321)", () => {
  it("opens on ⌥↵ and from the menu row, for any selection", () => {
    const board = boardWith(["sticky_note"]);
    const openProperties = vi.fn();
    const ctx = { ...contextFor(board), openProperties };
    const command = commandForShortcut(key("Enter", { alt: true }), ctx);
    expect(command?.id).toBe("properties");
    runCommand(command!, ctx);
    expect(openProperties).toHaveBeenCalledOnce();
    expect(commandById("properties")!.surfaces).toEqual(["menu", "palette"]);
    expect(shortcutLabel(commandById("properties")!.shortcut!)).toBe("⌥↵");
  });

  it("is not offered with nothing selected, and plain ↵ stays with the canvas", () => {
    const board = boardWith(["sticky_note"]);
    const empty = { ...contextFor(board, []), openProperties: vi.fn() };
    expect(commandForShortcut(key("Enter", { alt: true }), empty)).toBeNull();
    expect(commandForShortcut(key("Enter"), contextFor(board))).toBeNull();
  });

  it("does not let ⌥ change a key that has no ⌥ of its own", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const ctx = contextFor(board);
    expect(commandForShortcut(key("]", { mod: true, alt: true }), ctx)).toBeNull();
    expect(commandForShortcut(key("Delete", { alt: true }), ctx)).toBeNull();
  });
});

describe("«Тень» is one value command (ADR-322 §1)", () => {
  const shapes = (patches: Partial<Widget>[]) => {
    const board = new BoardDocument();
    patches.forEach((patch, index) =>
      createWidget(board, {
        id: `s${index}`,
        type: "shape",
        parentId: null,
        x: index * 200,
        y: 0,
        width: 100,
        height: 100,
        style: {},
        ...patch,
      } as Widget),
    );
    return board;
  };

  it("lists four levels with the current one checked and writes one undo step", () => {
    const board = shapes([{ style: { elevation: "raised" } }, { style: { elevation: "raised" } }]);
    const ctx = contextFor(board);
    const grid = commandById("shadow")!.grid!(ctx)!;
    expect(grid.layout).toBe("list");
    expect(grid.choices.map((choice) => choice.value)).toEqual(["none", "raised", "cardboard", "floating"]);
    expect(grid.current).toBe("raised");
    grid.pick("floating");
    expect(board.readWidget("s0")!.style?.elevation).toBe("floating");
    expect(board.readWidget("s1")!.style?.elevation).toBe("floating");
    grid.pick("none");
    expect(board.readWidget("s0")!.style?.elevation).toBeUndefined();
  });

  it("checks nothing for a mixed selection", () => {
    const board = shapes([{ style: { elevation: "raised" } }, {}]);
    expect(commandById("shadow")!.grid!(contextFor(board))!.current).toBe("");
  });

  it("is not offered for a sticky note, and is off for a locked shape", () => {
    const notes = boardWith(["sticky_note"]);
    expect(commandById("shadow")!.grid!(contextFor(notes))).toBeNull();
    expect(commandById("shadow")!.enabled(contextFor(notes))).toBe(false);
    const locked = shapes([{ locked: true }]);
    expect(commandById("shadow")!.enabled(contextFor(locked))).toBe(false);
  });

});

describe("a section's own rows are registry commands (T322 C4)", () => {
  const frames = (patch: Partial<Widget> = {}) => {
    const board = new BoardDocument();
    createWidget(board, {
      id: "f1",
      type: "frame",
      parentId: null,
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      title: "Section",
      ...patch,
    } as Widget);
    return board;
  };

  it("makes the section the room's cover and takes it back", () => {
    const board = frames();
    const ctx = contextFor(board, ["f1"]);
    const cover = commandById("frame.cover")!;
    expect(cover.label(ctx)).toBe("home.makeCover");
    runCommand(cover, ctx);
    expect(board.meta.get("coverFrameId")).toBe("f1");
    expect(cover.label(ctx)).toBe("home.useBoardCover");
    runCommand(cover, ctx);
    expect(board.meta.get("coverFrameId")).toBeUndefined();
  });

  it("offers «to table» on a free section and «to section» on a table only", () => {
    const free = { kind: "objects" as const, widgets: [...frames().widgets.values()] };
    const table = {
      kind: "objects" as const,
      widgets: [
        ...frames({ layout: { kind: "table", columns: [{ id: "c", title: "A" }], rows: [{ id: "r", title: "1" }], active: true } })
          .widgets.values(),
      ],
    };
    expect(commandById("frame.toTable")!.applies!(free)).toBe(true);
    expect(commandById("frame.toFree")!.applies!(free)).toBe(false);
    expect(commandById("frame.toTable")!.applies!(table)).toBe(false);
    expect(commandById("frame.toFree")!.applies!(table)).toBe(true);
  });

  it("turns a table back into a section and says the cells are kept", () => {
    const board = frames({
      layout: { kind: "table", columns: [{ id: "c", title: "A" }], rows: [{ id: "r", title: "1" }], active: true },
    });
    const notice = vi.fn();
    const ctx = { ...contextFor(board, ["f1"]), t: (key: string) => key, notice };
    runCommand(commandById("frame.toFree")!, ctx as CommandContext);
    expect(board.readWidget("f1")!.layout?.active).toBe(false);
    expect(notice).toHaveBeenCalledWith("section.view.removed");
  });

  it("is refused on a locked section", () => {
    const board = frames({ locked: true });
    expect(commandById("frame.toTable")!.enabled(contextFor(board, ["f1"]))).toBe(false);
  });
});

describe("grouping", () => {
  it("selects every member after the group is made", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const ctx = contextFor(board);
    const selected = vi.fn();
    commandById("group")!.run!({ ...ctx, select: selected });

    const groupId = board.widgets.get("w0")!.groupId;
    expect(groupId).toBeTruthy();
    expect(selected).toHaveBeenCalledWith(["w0", "w1"]);
    expect(selectionHasGroup(contextFor(board))).toBe(true);
  });
});

describe("edit text is a registry command (T8)", () => {
  it("is offered for one editable object, in the menu, the panel and the search", () => {
    const board = boardWith(["sticky_note"]);
    const edit = vi.fn();
    const ctx = { ...contextFor(board, ["w0"]), editText: edit };
    const command = commandById("editText")!;
    expect(command.surfaces).toEqual(expect.arrayContaining(["menu", "panel", "palette"]));
    expect(command.enabled(ctx)).toBe(true);
    command.run?.(ctx);
    expect(edit).toHaveBeenCalledWith("w0");
  });

  it("is not offered for a multi-selection or a locked object", () => {
    const board = boardWith(["sticky_note", "sticky_note"]);
    const command = commandById("editText")!;
    expect(command.enabled(contextFor(board))).toBe(false);
    const locked = boardWith(["sticky_note"]);
    createWidget(locked, {
      id: "locked",
      type: "sticky_note",
      parentId: null,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      locked: true,
    });
    locked.widgets.delete("w0");
    expect(command.enabled(contextFor(locked, ["locked"]))).toBe(false);
  });

  it("keeps every menu-surface command in the canvas menu", () => {
    const board = boardWith(["sticky_note", "shape"]);
    const ctx = contextFor(board);
    const menuIds = commandsFor("menu", ctx).map((command) => command.id);
    // The owner's rule: the menu is the full registry, not a shortened list (T8).
    expect(menuIds).toEqual(
      COMMANDS.filter((command) => command.surfaces.includes("menu")).map(
        (command) => command.id,
      ),
    );
    expect(menuIds).toContain("editText");
  });
});

describe("reactions are found by id, not by position (UX-069)", () => {
  it("pairs every reaction command with its own emoji and nothing else", () => {
    expect(reactionCommands().map((command) => [command.id, reactionOf(command.id)?.emoji])).toEqual([
      ["run.reaction.like", "👍"],
      ["run.reaction.love", "❤️"],
      ["run.reaction.fire", "🔥"],
      ["run.reaction.wow", "😮"],
      ["run.reaction.cheer", "🎉"],
      ["run.reaction.clap", "👏"],
    ]);
  });

  it("keeps a command without a menu row out of the reactions, wherever it stands", () => {
    const hidden = CHROME_COMMANDS.filter((command) => command.inMenu === false);
    // `home.open` is one today; the next one must not shift the emoji either.
    expect(hidden.map((command) => command.id)).toContain("home.open");
    expect(reactionOf("home.open")).toBeUndefined();
    expect(reactionCommands().map((command) => command.id)).not.toContain("home.open");
    expect(commandGroup(CHROME_COMMANDS.find((command) => command.id === "home.open")!)).toBe("main");
    for (const command of reactionCommands()) expect(command.title).toBe(reactionOf(command.id)!.key);
  });
});
