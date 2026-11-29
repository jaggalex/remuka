import { describe, expect, it, vi } from "vitest";
import { BoardDocument, createWidget, type StyleSnapshot } from "@remo/doc";
import type { Widget } from "@remo/model";
import type { CommandContext } from "../commands";
import type { MenuItem } from "../ContextMenu";
import { MENUS, type MenusFile } from "./menus";
import { menuContextFor, menuGroups } from "./menuRows";

/** Rows built from menus.json (T322 C): what is left out, what is kept, what is joined. */

const base = (id: string, type: Widget["type"], extra: Partial<Widget> = {}): Widget =>
  ({ id, type, parentId: null, x: 0, y: 0, width: 160, height: 120, style: {}, ...extra }) as Widget;

function contextWith(widgets: Widget[]): CommandContext {
  const board = new BoardDocument();
  for (const widget of widgets) createWidget(board, widget);
  const state = { style: null as StyleSnapshot | null };
  return {
    board,
    widgets: [...board.widgets.values()],
    ids: widgets.map((widget) => widget.id),
    copy: vi.fn(),
    cut: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    select: vi.fn(),
    info: vi.fn(),
    styleClipboard: { get: () => state.style, set: (next) => void (state.style = next) },
    actor: { id: "a", name: "Ann" },
    canManage: false,
    refuseUnlock: vi.fn(),
    copyLink: vi.fn(),
  };
}

const t = (key: string) => key;
const ids = (groups: MenuItem[][]) =>
  groups.map((group) => group.map((row) => row.commandId ?? (row.iconRow ? "icons" : row.label)));

describe("which menu a selection opens", () => {
  it("names the object's own context, the table view and the multi-selection", () => {
    expect(menuContextFor([base("n", "sticky_note")])).toBe("sticky_note");
    expect(menuContextFor([base("f", "frame")])).toBe("frame");
    expect(
      menuContextFor([
        base("t", "frame", { layout: { kind: "table", columns: [], rows: [], active: true } }),
      ]),
    ).toBe("table");
    expect(menuContextFor([base("a", "sticky_note"), base("b", "shape")])).toBe("multi");
    expect(menuContextFor([base("x", "timer")])).toBe("other");
  });
});

describe("rows from menus.json", () => {
  it("builds the note menu: icons, its rows and submenus, search, delete", () => {
    const note = base("n", "sticky_note", { style: { fillColor: "#f4e0a8" } });
    const groups = menuGroups("sticky_note", { context: contextWith([note]), t });
    expect(ids(groups)).toEqual([
      ["icons"],
      [
        "editText",
        "colour",
        "menu.group.text",
        "menu.group.rotate",
        "menu.group.order",
        "menu.group.style",
        "lock",
        "properties",
      ],
      ["search.open"],
      ["delete"],
    ]);
    expect(groups[0]![0]!.iconRow!.map((row) => row.commandId)).toEqual(["copy", "cut", "duplicate", "copyLink"]);
  });

  it("keeps only the reading rows in a read-only room and drops a submenu left empty", () => {
    const note = base("n", "sticky_note");
    const groups = menuGroups("sticky_note", {
      context: contextWith([note]),
      t,
      readOnly: (id) => id === "copy" || id === "properties",
    });
    expect(ids(groups)).toEqual([["icons"], ["properties"]]);
    expect(groups[0]![0]!.iconRow!.map((row) => row.commandId)).toEqual(["copy"]);
  });

  it("applies a per-id change and joins a pair onto one row", () => {
    const file: MenusFile = {
      submenus: {},
      auxiliaryBars: MENUS.auxiliaryBars,
      contexts: {
        canvas: { scope: "canvas", menu: [[{ pair: ["paste", "unlockAll"] }]] },
      },
    };
    const action = vi.fn();
    const groups = menuGroups(
      "canvas",
      { context: contextWith([]), t, override: { paste: { action, disabled: false } } },
      file,
    );
    expect(groups[0]!.map((row) => row.commandId)).toEqual(["paste", "unlockAll"]);
    expect(groups[0]![0]!.pairedWithNext).toBe(true);
    groups[0]![0]!.action!();
    expect(action).toHaveBeenCalledOnce();
  });

  it("greys out a submenu whose rows are all unavailable", () => {
    const note = base("n", "sticky_note");
    const groups = menuGroups("sticky_note", { context: { ...contextWith([note]), ids: [] }, t }, MENUS);
    const order = groups.flat().find((row) => row.label === "menu.group.order")!;
    expect(order.disabled).toBe(true);
  });
});
