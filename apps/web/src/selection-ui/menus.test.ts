import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { axisCommandsFor, type AxisTarget } from "../commandsAxis";
import { COMMANDS, type MenuSubject } from "../commands";
import { KANBAN_COMMANDS } from "../commandsKanban";
import { TABLE_CELL_COMMANDS } from "../commandsTableCell";
import { enWork } from "../i18n/en-work";
import { ruWork } from "../i18n/ru-work";
import {
  barOrder,
  commandApplies,
  KANBAN_TARGETS,
  MENUS,
  menuProblems,
  OBJECT_ROW_LIMIT,
  PART_ROW_LIMIT,
  partGroups,
  reachableIds,
  topLevelRows,
  type MenusFile,
} from "./menus";

/**
 * `menus.json` is checked by the build (ADR-322 §2, §3, §5; T322 B).
 *
 * Three promises: every id is a real command of the right kind; every command that can
 * ever apply to a menu's subject is reachable from that menu, and nothing else is; and
 * each menu stays within the limits the owner set — 12 rows for an object, 8 for a part,
 * submenus two levels deep, the dangerous command alone at the end.
 */

const base = (id: string, type: Widget["type"], extra: Partial<Widget> = {}): Widget =>
  ({ id, type, parentId: null, x: 0, y: 0, width: 160, height: 120, style: {}, ...extra }) as Widget;

/** One representative selection per object menu; the menu is checked against it. */
const SUBJECTS: Record<string, MenuSubject> = {
  sticky_note: { kind: "objects", widgets: [base("n", "sticky_note", { style: { fillColor: "#f4e0a8" } })] },
  shape: { kind: "objects", widgets: [base("s", "shape", { style: { fillColor: "#cddff8" } })] },
  text: { kind: "objects", widgets: [base("t", "text", { style: { color: "#1e2136" } })] },
  connector: {
    kind: "objects",
    widgets: [base("c", "connector", { start: { item: "a" }, end: { item: "b" }, style: { strokeColor: "#1a6ad8" } })],
  },
  image: { kind: "objects", widgets: [base("i", "image")] },
  frame: { kind: "objects", widgets: [base("f", "frame", { title: "Section" })] },
  table: {
    kind: "objects",
    widgets: [
      base("tb", "frame", {
        title: "Table",
        layout: { kind: "table", columns: [{ id: "c1", title: "A" }], rows: [{ id: "r1", title: "1" }], active: true },
      }),
    ],
  },
  kanban: { kind: "objects", widgets: [base("k", "kanban")] },
  card: { kind: "objects", widgets: [base("cd", "card", { title: "Card" })] },
  multi: {
    kind: "objects",
    widgets: [
      base("n1", "sticky_note", { style: { fillColor: "#f4e0a8" } }),
      base("n2", "sticky_note", { x: 200, style: { fillColor: "#f4e0a8" } }),
    ],
  },
  other: { kind: "objects", widgets: [base("st", "stamp")] },
  canvas: { kind: "canvas" },
};

const AXES: AxisTarget[] = ["table.column", "table.row", "kanban.column", "kanban.lane"];
const KANBAN_PARTS = ["kanban.card", "kanban.cell", "kanban.body"] as const;

const registryIds = (context: string) => reachableIds(MENUS, context).filter((id) => id !== "search.open");

describe("menus.json", () => {
  it("has no structural problem", () => {
    expect(menuProblems(MENUS)).toEqual([]);
  });

  it("reads the toolbar order and keeps More as the last slot", () => {
    expect(barOrder("shape")).toEqual([
      "colour", "shape.border", "shape.borderWidth", "shape.kind", "editText", "connect", "more",
    ]);
    expect(barOrder("sticky_note").at(-1)).toBe("more");
    expect(barOrder("stickerSheet").at(-1)).toBe("more");
  });

  it("has a menu for every object subject, every axis and every kanban part", () => {
    const names = Object.keys(MENUS.contexts).sort();
    expect(names).toEqual([...Object.keys(SUBJECTS), ...AXES, ...KANBAN_PARTS, "table.cell"].sort());
  });

  it("reaches every command that applies to an object menu, and nothing that does not", () => {
    for (const [context, subject] of Object.entries(SUBJECTS)) {
      const expected = COMMANDS.filter(
        (command) => command.surfaces.includes("menu") && commandApplies(command, subject),
      ).map((command) => command.id);
      expect([...registryIds(context)].sort(), context).toEqual([...expected].sort());
    }
  });

  it("reaches every command of an axis and of a kanban part", () => {
    for (const axis of AXES) {
      expect([...registryIds(axis)].sort(), axis).toEqual(axisCommandsFor(axis).map((c) => c.id).sort());
    }
    for (const context of KANBAN_PARTS) {
      const targets = KANBAN_TARGETS[context]!;
      const expected = KANBAN_COMMANDS.filter((command) => targets.includes(command.target)).map((command) => command.id);
      expect([...registryIds(context)].sort(), context).toEqual([...expected].sort());
    }
  });

  it("reaches every table cell command within the part limit", () => {
    expect(registryIds("table.cell")).toEqual(TABLE_CELL_COMMANDS.map((command) => command.id));
    expect(topLevelRows(MENUS.contexts["table.cell"]!)).toBeLessThanOrEqual(PART_ROW_LIMIT);
  });

  it("keeps the find-an-action row in every object menu", () => {
    for (const context of Object.keys(SUBJECTS)) {
      expect(reachableIds(MENUS, context), context).toContain("search.open");
    }
  });

  it("names every submenu in both languages", () => {
    for (const [name, sub] of Object.entries(MENUS.submenus)) {
      expect((ruWork as Record<string, string>)[sub.label], `ru ${name}`).toBeTruthy();
      expect((enWork as Record<string, string>)[sub.label], `en ${name}`).toBeTruthy();
    }
  });
});

describe("a part's menu", () => {
  it("reads as ids per group, with the two moves as one pair (T322 C4)", () => {
    expect(partGroups("kanban.column")).toEqual([
      ["axis.rename", "axis.insertBefore", "axis.insertAfter", ["axis.moveBack", "axis.moveForward"]],
      ["kanban.column.color", "kanban.column.wip"],
      ["axis.delete"],
    ]);
    expect(partGroups("kanban.cell")).toEqual([["kanban.card.add"], ["kanban.column.add", "kanban.lane.add"]]);
    expect(partGroups("nope")).toEqual([]);
  });
});

describe("the checks themselves", () => {
  const copy = (): MenusFile => JSON.parse(JSON.stringify(MENUS)) as MenusFile;

  it("refuses an unknown id and an id of the wrong kind", () => {
    const file = copy();
    (file.contexts.shape!.menu[1] as string[]).push("nope");
    (file.contexts["table.column"]!.menu[0] as unknown[]).push("kanban.column.wip");
    const problems = menuProblems(file).join("\n");
    expect(problems).toContain("shape: nope is not a object menu command");
    expect(problems).toContain("table.column: kanban.column.wip is not a table.column menu command");
  });

  it("refuses a menu over its limit", () => {
    const file = copy();
    const spec = file.contexts["kanban.lane"]!;
    while (topLevelRows(spec) <= PART_ROW_LIMIT) (spec.menu[0] as string[]).push("axis.rename");
    expect(menuProblems(file).join("\n")).toContain(`kanban.lane: ${PART_ROW_LIMIT + 1} rows, limit ${PART_ROW_LIMIT}`);
    expect(OBJECT_ROW_LIMIT).toBe(12);
  });

  it("rejects invalid toolbar controls and a toolbar over the limit", () => {
    const file = copy();
    file.contexts.shape!.bar!.push("text.link");
    expect(menuProblems(file)).toEqual([
      "shape: bar has 8 buttons, limit 7",
      "shape: bar must end with more",
      "shape: unknown bar control text.link",
    ]);
  });

  it("counts a value command's choices toward the submenu depth", () => {
    const file = copy();
    file.submenus.extra = { label: "menu.group.order", icon: "plus", items: ["text.size"] };
    file.submenus.textStyle!.items = ["@extra"];
    expect(menuProblems(file).join("\n")).toContain("sticky_note: submenus 3 deep, limit 2");
  });

  it("refuses a third level of submenus and a delete that is not last", () => {
    const file = copy();
    file.submenus.a = { label: "menu.group.order", icon: "plus", items: ["@b"] };
    file.submenus.b = { label: "menu.group.order", icon: "plus", items: ["@c"] };
    file.submenus.c = { label: "menu.group.order", icon: "plus", items: ["front"] };
    (file.contexts.image!.menu[1] as string[]).push("@a");
    file.contexts.text!.menu = [["delete"], ["editText"]];
    const problems = menuProblems(file).join("\n");
    expect(problems).toContain("image: submenus 3 deep, limit 2");
    expect(problems).toContain("text: delete must be alone in the last group");
  });
});
