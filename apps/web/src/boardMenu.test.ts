import { describe, expect, it, vi } from "vitest";
import { BoardDocument, createWidget, type StyleSnapshot } from "@remo/doc";
import type { KanbanState, Widget, WidgetType } from "@remo/model";
import { buildBoardMenu } from "./boardMenu";
import { registryCommand, type CommandContext } from "./commands";
import type { MenuItem } from "./ContextMenu";

/**
 * The canvas menu's order is the registry's (ADR-267 §3, task T6).
 *
 * These checks walk every kind of target a right-click can land on, because the order
 * used to be a hand-kept list in `boardMenu.ts` and drift showed up first on the one
 * target nobody re-checked. "Delete last" is asserted per target for the same reason.
 */

function widget(id: string, type: WidgetType, overrides: Partial<Widget> = {}): Widget {
  return {
    id,
    type,
    parentId: null,
    x: 0,
    y: 0,
    width: 120,
    height: 100,
    style: { fillColor: "#f4e0a8" },
    ...overrides,
  };
}

const kanbanState: KanbanState = {
  columns: [
    { id: "col0", title: "Todo", accent: "#9ca3af", width: 400 },
    { id: "col1", title: "Doing", accent: "#f2b94a", width: 400 },
  ],
  swimlanes: [{ id: "lane0", title: "Lane" }],
  cards: { card1: { columnId: "col1", swimlaneId: "lane0", order: "n" } },
  newColumnWidth: 400,
  headerHeight: 48,
};

function boardWith(widgets: Widget[]): BoardDocument {
  const board = new BoardDocument();
  for (const value of widgets) createWidget(board, value);
  return board;
}

function contextFor(board: BoardDocument, ids: string[]): CommandContext {
  const state = { ids, style: null as StyleSnapshot | null };
  return {
    board,
    widgets: [...board.widgets.values()],
    ids,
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

const t = (key: string) => key;

function menuFor(
  target: Parameters<typeof buildBoardMenu>[0]["target"],
  board: BoardDocument,
  options: { ids?: string[]; writeBlocked?: boolean } = {},
) {
  return buildBoardMenu({
    target,
    point: { x: 10, y: 10, world: { x: 10, y: 10 } },
    board,
    kanbanStates: { kanban1: kanbanState },
    commandContext: contextFor(board, options.ids ?? []),
    writeBlocked: options.writeBlocked ?? false,
    copyIds: async () => true,
    duplicateIds: () => undefined,
    pasteSelection: async () => undefined,
    count: (_key, n) => `${n} objects`,
    t,
  }).menu!;
}

/** Every command a menu reaches, icon rows and submenus opened. */
const deepIds = (groups: MenuItem[][]): string[] =>
  groups.flat().flatMap((row) =>
    row.iconRow ? deepIds([row.iconRow]) : row.submenu ? deepIds(row.submenu.groups) : row.commandId ? [row.commandId] : [],
  );

/** Bodies of the groups as command ids, so the shape of the menu is readable. */
const idsOf = (groups: MenuItem[][]) => groups.map((group) => group.map((item) => item.commandId));

describe("a value command in the canvas menu (ADR-322 §1)", () => {
  it("opens «Тень» as a list of levels on a shape and leaves it out on a note", () => {
    const shape = boardWith([widget("s1", "shape")]);
    const rows = menuFor({ kind: "selection", ids: ["s1"] }, shape, { ids: ["s1"] }).groups.flat();
    const shadow = rows.find((row) => row.commandId === "shadow")!;
    expect(shadow.grid?.layout).toBe("list");
    expect(shadow.grid?.choices.map((choice) => choice.value)).toEqual(["none", "raised", "cardboard", "floating"]);
    expect(shadow.action).toBeUndefined();

    const note = boardWith([widget("n1", "sticky_note")]);
    const noteRows = menuFor({ kind: "selection", ids: ["n1"] }, note, { ids: ["n1"] }).groups.flat();
    expect(noteRows.some((row) => row.commandId === "shadow")).toBe(false);
  });
});

describe("the canvas menu", () => {
  it("names what was right-clicked", () => {
    const board = boardWith([widget("n1", "sticky_note")]);
    expect(menuFor({ kind: "selection", ids: ["n1"] }, board).title).toBe("tool.sticky");

    const shape = boardWith([widget("s1", "shape")]);
    expect(menuFor({ kind: "selection", ids: ["s1"] }, shape).title).toBe("tool.shape");

    const table = boardWith([
      widget("f1", "frame", {
        layout: {
          kind: "table",
          columns: [{ id: "c1", title: "Now" }],
          rows: [{ id: "r1", title: "Step" }],
          active: true,
        },
      }),
    ]);
    expect(menuFor({ kind: "selection", ids: ["f1"] }, table).title).toBe("section.view.table");

    const two = boardWith([widget("n1", "sticky_note"), widget("n2", "sticky_note")]);
    expect(menuFor({ kind: "selection", ids: ["n1", "n2"] }, two).title).toBe("2 objects");

    const empty = boardWith([]);
    expect(menuFor({ kind: "selection", ids: [] }, empty).title).toBe("menu.canvas");
  });

  it("builds every object menu from menus.json: icons first, delete alone last (ADR-322)", () => {
    const cases: Array<[string, Widget[]]> = [
      ["a note", [widget("n1", "sticky_note")]],
      ["a shape", [widget("s1", "shape")]],
      ["free text", [widget("t1", "text")]],
      ["a picture", [widget("i1", "image")]],
      ["a frame", [widget("f1", "frame")]],
      ["a line", [widget("c1", "connector", { start: { item: "n1" }, end: { item: "n2" } })]],
      ["two notes", [widget("n1", "sticky_note"), widget("n2", "sticky_note")]],
    ];
    for (const [name, widgets] of cases) {
      const board = boardWith(widgets);
      const ids = widgets.map((entry) => entry.id);
      const menu = menuFor({ kind: "selection", ids }, board, { ids });
      expect(menu.groups.flat().length, name).toBeLessThanOrEqual(12);
      const icons = menu.groups[0]![0]!;
      expect(icons.iconRow?.map((row) => row.commandId).slice(0, 3), name).toEqual(["copy", "cut", "duplicate"]);
      const last = menu.groups[menu.groups.length - 1]!;
      expect(last.map((row) => row.commandId), name).toEqual(["delete"]);
      expect(last[0]!.danger, name).toBe(true);
      expect(menu.groups[menu.groups.length - 2]!.map((row) => row.commandId), name).toEqual(["search.open"]);
    }
  });

  it("opens the sticky note menu with text editing, colour and submenus", () => {
    const board = boardWith([widget("n1", "sticky_note")]);
    const menu = menuFor({ kind: "selection", ids: ["n1"] }, board, { ids: ["n1"] });
    expect(idsOf(menu.groups)[1]?.slice(0, 2)).toEqual(["editText", "colour"]);
    expect(menu.groups[1]?.[0]?.label).toBe("menu.editText");
    const order = menu.groups[1]!.find((row) => row.label === "menu.group.order")!;
    expect(order.submenu?.groups[0]?.map((row) => row.commandId)).toEqual(["front", "forward", "backward", "back"]);
    expect(deepIds(menu.groups)).not.toContain("tidy");
  });

  it("keeps Delete last on the kanban's own menus", () => {
    const board = boardWith([widget("kanban1", "kanban"), widget("card1", "card")]);
    const targets = [
      ["column", { kind: "column", kanbanId: "kanban1", columnId: "col0", index: 0 }],
      ["swimlane", { kind: "swimlane", kanbanId: "kanban1", swimlaneId: "lane0", index: 0 }],
    ] as const;
    const labels: Record<string, string> = {
      column: "section.axis.deleteColumn",
      swimlane: "menu.deleteSwimlane…",
    };
    for (const [name, target] of targets) {
      const menu = menuFor(target, board);
      for (const row of menu.groups.flat()) expect(registryCommand(row.commandId!), row.label).toBeDefined();
      for (const row of menuFor(target, board, {writeBlocked: true}).groups.flat()) {
        expect(row.disabled, row.commandId).toBe(true);
      }
      const last = menu.groups[menu.groups.length - 1]!;
      expect(last[last.length - 1]!.label, name).toBe(labels[name]);
      expect(last[last.length - 1]!.danger, name).toBe(true);
    }
  });

  it("builds a kanban column and lane menu from the axis list, inserting on either side", () => {
    const board = boardWith([widget("kanban1", "kanban"), widget("card1", "card")]);
    const column = menuFor({ kind: "column", kanbanId: "kanban1", columnId: "col0", index: 0 }, board);
    expect(idsOf(column.groups)).toEqual([
      ["axis.rename", "axis.insertBefore", "axis.insertAfter", "axis.moveBack", "axis.moveForward"],
      ["kanban.column.color", "kanban.column.wip"],
      ["axis.delete"],
    ]);
    const lane = menuFor({ kind: "swimlane", kanbanId: "kanban1", swimlaneId: "lane0", index: 0 }, board);
    expect(idsOf(lane.groups)).toEqual([
      ["axis.rename", "axis.insertBefore", "axis.insertAfter", "axis.moveBack", "axis.moveForward"],
      ["axis.delete"],
    ]);
    const rows = column.groups.flat();
    expect(rows.find((row) => row.commandId === "axis.moveBack")?.pairedWithNext).toBe(true);
    expect(rows.find((row) => row.commandId === "axis.moveBack")?.disabled).toBe(true);
  });

  it("adds a card to the right-clicked cell and keeps the kanban's own rows there", () => {
    const board = boardWith([widget("kanban1", "kanban"), widget("card1", "card")]);
    const added: string[][] = [];
    const result = buildBoardMenu({
      target: { kind: "cell", kanbanId: "kanban1", columnId: "col1", swimlaneId: "lane0" },
      point: { x: 10, y: 10, world: { x: 10, y: 10 } },
      board,
      kanbanStates: { kanban1: kanbanState },
      commandContext: contextFor(board, []),
      writeBlocked: false,
      copyIds: async () => true,
      duplicateIds: () => undefined,
      pasteSelection: async () => undefined,
      addCard: (...where) => added.push(where),
      t,
    });
    const menu = result.menu!;
    expect(menu.title).toBe("menu.cell");
    expect(idsOf(menu.groups)).toEqual([["kanban.card.add"], ["kanban.column.add", "kanban.lane.add", "kanban.menu"]]);
    menu.groups[0]![0]!.action!();
    expect(added).toEqual([["kanban1", "col1", "lane0"]]);
    for (const row of menu.groups.flat()) expect(registryCommand(row.commandId!), row.label).toBeDefined();
  });

  it("adds a column and a lane from the object menu of a whole kanban (ADR-364 §5)", () => {
    const board = boardWith([widget("kanban1", "kanban")]);
    const whole = { kind: "selection", ids: ["kanban1"] } as const;
    const ids = deepIds(menuFor({ ...whole, ids: ["kanban1"] }, board, { ids: ["kanban1"] }).groups);
    expect(ids).toEqual(expect.arrayContaining(["kanban.column.add", "kanban.lane.add", "copy", "lock", "delete"]));
    const refused = menuFor({ ...whole, ids: ["kanban1"] }, board, { ids: ["kanban1"], writeBlocked: true });
    expect(refused.groups.flat().map((row) => row.commandId)).not.toContain("kanban.lane.add");
  });

  it("gives a card its colour with «as the column», and leaves it alone in a locked kanban", () => {
    const card = widget("card1", "card", { parentId: "kanban1", style: {} });
    const open = menuFor({ kind: "selection", ids: ["card1"] }, boardWith([widget("kanban1", "kanban"), card]), { ids: ["card1"] });
    const colour = open.groups.flat().find((row) => row.commandId === "kanban.card.color")!;
    expect(colour.grid?.choices).toHaveLength(14);
    expect(colour.grid?.reset?.active).toBe(true);

    const locked = boardWith([{ ...widget("kanban1", "kanban"), locked: true }, card]);
    const menu = menuFor({ kind: "selection", ids: ["card1"] }, locked, { ids: ["card1"] });
    const usable = menu.groups.flat().filter((row) => !row.disabled && !row.iconRow).map((row) => row.commandId);
    expect(usable).not.toContain("delete");
    expect(usable).not.toContain("kanban.card.color");
    expect(usable).toContain("properties");
    expect(menu.note).toBe("search.locked");
    expect(menu.groups.flat().find((row) => row.commandId === "delete")!.reason).toBe("search.locked");
  });

  it("stops on a lock what writes, and leaves what only looks or gathers (ADR-364, ADR-367)", () => {
    const flat = (rows: MenuItem[]): MenuItem[] =>
      rows.flatMap((row) => [row, ...flat(row.iconRow ?? []), ...flat(row.submenu?.groups.flat() ?? [])]);
    const off = (board: BoardDocument, ids: string[]) => {
      const rows = flat(menuFor({ kind: "selection", ids }, board, { ids }).groups.flat());
      return (id: string) => rows.find((row) => row.commandId === id)?.disabled;
    };
    const note = off(boardWith([widget("n1", "sticky_note", { locked: true, backContent: "Answer" })]), ["n1"]);
    expect(note("clearContent")).toBe(true);
    expect(note("sticky.peek")).toBe(false);

    const kanban = off(boardWith([widget("kanban1", "kanban", { locked: true })]), ["kanban1"]);
    expect(kanban("kanban.column.add")).toBe(true);
    expect(kanban("kanban.lane.add")).toBe(true);

    // Grouping is not content: a locked group still comes apart (ADR-367 §4).
    const member = (id: string) => widget(id, "sticky_note", { locked: true, groupId: "g" });
    const group = off(boardWith([member("a"), member("b")]), ["a", "b"]);
    expect(group("clearContent")).toBe(true);
    expect(group("ungroup")).toBe(false);
  });

  it("offers the other side of a sticker only when it has one, to a reader too", () => {
    const plain = boardWith([widget("n1", "sticky_note")]);
    const both = boardWith([widget("n1", "sticky_note", { backContent: "Answer" })]);
    const target = { kind: "selection" as const, ids: ["n1"] };
    const row = (board: typeof plain) => menuFor(target, board, { ids: ["n1"], writeBlocked: true })
      .groups.flat().find((entry) => entry.commandId === "sticky.peek");
    expect(row(plain)).toBeUndefined();
    expect(row(both)).toBeDefined();
    expect(row(both)?.disabled).toBeFalsy();
  });

  it("offers the palette grid on a note, a shape and a line", () => {
    const board = boardWith([
      widget("n1", "sticky_note", { style: { fillColor: "#f4e0a8" } }),
      widget("s1", "shape", { style: { fillColor: "#cddff8" } }),
      widget("c1", "connector", { style: { strokeColor: "#1a6ad8" } }),
    ]);
    const gridFor = (id: string) =>
      idsOf(menuFor({ kind: "selection", ids: [id] }, board, { ids: [id] }).groups)
        .flat()
        .includes("colour")
        ? menuFor({ kind: "selection", ids: [id] }, board, { ids: [id] })
            .groups.flat()
            .find((item) => item.commandId === "colour")!.grid
        : null;

    // A fill offers the 100 and 300 rows in the window's order — 7 × 2.
    const note = gridFor("n1");
    expect(note?.choices).toHaveLength(14);
    expect(note?.choices[0]?.value).toBe("#f3f1ec");
    expect(note?.current).toBe("#f4e0a8");
    expect(gridFor("s1")?.current).toBe("#cddff8");
    // A line has one row: 600.
    const line = gridFor("c1");
    expect(line?.choices).toHaveLength(7);
    expect(line?.choices[0]?.value).toBe("#58534e");
  });

  it("writes the chosen colour through the document command", () => {
    const board = boardWith([widget("n1", "sticky_note", { style: { fillColor: "#f4e0a8" } })]);
    const menu = menuFor({ kind: "selection", ids: ["n1"] }, board, { ids: ["n1"] });
    const grid = menu.groups.flat().find((item) => item.commandId === "colour")!.grid!;
    grid.pick("#f9d3cd");
    expect(board.readWidget("n1")!.style?.fillColor).toBe("#f9d3cd");
    // Locked objects keep their sheet: the grid is not offered at all.
    board.widgets.set("n1", { ...board.readWidget("n1")!, locked: true });
    const locked = menuFor({ kind: "selection", ids: ["n1"] }, board, { ids: ["n1"] });
    expect(locked.groups.flat().some((item) => item.commandId === "colour")).toBe(false);
  });

  it("keeps only the readable rows in a read-only room", () => {
    const board = boardWith([widget("n1", "sticky_note")]);
    const menu = menuFor({ kind: "selection", ids: ["n1"] }, board, {
      ids: ["n1"],
      writeBlocked: true,
    });
    const ids = deepIds(menu.groups);
    expect(ids).toContain("copy");
    expect(ids).toContain("properties");
    expect(ids).not.toContain("colour");
    expect(ids).not.toContain("delete");
  });

  it("puts the search row last, before the danger group (T7)", () => {
    const board = boardWith([widget("n1", "sticky_note")]);
    const groups = menuFor({ kind: "selection", ids: ["n1"] }, board, { ids: ["n1"] }).groups;
    const ids = idsOf(groups).flat();
    expect(ids).toContain("search.open");

    const searchGroup = groups.findIndex((group) =>
      group.some((row) => row.commandId === "search.open"),
    );
    // Its own group, immediately before the one that holds Delete.
    expect(searchGroup).toBe(groups.length - 2);
    expect(idsOf(groups)[groups.length - 1]).toContain("delete");
    const row = groups[searchGroup]![0]!;
    expect(row.label).toBe("search.action");
    expect(row.shortcut).toBe("⌘K");

    // The empty canvas offers it too: the spec gives the row to the canvas, not only
    // to a selection.
    const canvas = menuFor({ kind: "selection", ids: [] }, boardWith([])).groups;
    expect(idsOf(canvas).flat()).toContain("search.open");
  });
});
