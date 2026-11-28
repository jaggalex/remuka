import type { IconName } from "@remo/ui";
import type { TranslationKey } from "./i18n";

/**
 * The axes of a table and a kanban as one list of commands (ADR-324 §1, T322 A3).
 *
 * A table column or row and a kanban column or swimlane are axes: the same actions, in
 * the same order, under one id each — rename, insert before and after, move back and
 * forward, the axis's own commands, delete. What an action does still depends on the
 * container, so the menus bind each id to its own document write; what the person sees
 * (which rows, in which order, with which icon) is decided here, once.
 *
 * Labels are per target for now: the table and the kanban keep the words people and the
 * browser scenarios already know. Making the words the same is a separate step (T322 F/H).
 */
export type AxisTarget = "table.column" | "table.row" | "kanban.column" | "kanban.lane";

/** Shared actions, then the axis's own, then the dangerous one last (ADR-324 §1). */
export type AxisGroup = "main" | "own" | "danger";
export const AXIS_GROUPS: readonly AxisGroup[] = ["main", "own", "danger"];

export interface AxisCommand {
  id: string;
  group: AxisGroup;
  icon: IconName;
  /** The row's words for each target it applies to; a target without one has no row. */
  label: Partial<Record<AxisTarget, TranslationKey>>;
  /** Shares one row with the next command ("Move left · right", ADR-311). */
  pairedWithNext?: boolean;
  /** The short word shown for the second half of a pair, by target. */
  visibleLabel?: Partial<Record<AxisTarget, TranslationKey>>;
}

export const AXIS_COMMANDS: readonly AxisCommand[] = [
  {
    id: "axis.rename",
    group: "main",
    icon: "pencil",
    label: {
      "table.column": "section.axis.rename",
      "table.row": "section.axis.rename",
      "kanban.column": "menu.renameColumn",
      "kanban.lane": "menu.renameSwimlane",
    },
  },
  {
    id: "axis.insertBefore",
    group: "main",
    icon: "plus",
    label: {
      "table.column": "section.axis.insertLeft",
      "table.row": "section.axis.insertAbove",
      "kanban.column": "menu.addColumnLeft",
      "kanban.lane": "menu.addSwimlaneAbove",
    },
  },
  {
    id: "axis.insertAfter",
    group: "main",
    icon: "plus",
    label: {
      "table.column": "section.axis.insertRight",
      "table.row": "section.axis.insertBelow",
      "kanban.column": "menu.addColumnRight",
      "kanban.lane": "menu.addSwimlaneBelow",
    },
  },
  {
    id: "axis.moveBack",
    group: "main",
    icon: "undo",
    pairedWithNext: true,
    label: {
      "table.column": "section.axis.moveLeft",
      "table.row": "section.axis.moveUp",
      "kanban.column": "menu.moveLeft",
      "kanban.lane": "menu.moveUp",
    },
  },
  {
    id: "axis.moveForward",
    group: "main",
    icon: "redo",
    label: {
      "table.column": "section.axis.moveRight",
      "table.row": "section.axis.moveDown",
      "kanban.column": "menu.moveRight",
      "kanban.lane": "menu.moveDown",
    },
    visibleLabel: {
      "table.column": "section.axis.right",
      "table.row": "section.axis.down",
      "kanban.column": "section.axis.right",
      "kanban.lane": "section.axis.down",
    },
  },
  {
    id: "axis.duplicate",
    group: "own",
    icon: "duplicate",
    label: {
      "table.column": "section.axis.duplicateColumn",
      "table.row": "section.axis.duplicateRow",
    },
  },
  {
    id: "axis.vertical",
    group: "own",
    icon: "text-size",
    label: {
      "table.column": "section.axis.rotate",
      "table.row": "section.axis.rotate",
    },
  },
  {
    id: "kanban.column.color",
    group: "own",
    icon: "palette",
    label: { "kanban.column": "menu.columnColor" },
  },
  {
    id: "kanban.column.wip",
    group: "own",
    icon: "kanban",
    label: { "kanban.column": "menu.columnWip" },
  },
  {
    id: "axis.delete",
    group: "danger",
    icon: "trash",
    label: {
      "table.column": "section.axis.deleteColumn",
      "table.row": "section.axis.deleteRow",
      "kanban.column": "menu.deleteColumn",
      "kanban.lane": "menu.deleteSwimlane",
    },
  },
];

/** The commands of one axis, in reading order, each with its words for that axis. */
export function axisCommandsFor(target: AxisTarget): Array<AxisCommand & { text: TranslationKey; visible?: TranslationKey }> {
  return AXIS_GROUPS.flatMap((group) =>
    AXIS_COMMANDS.filter((command) => command.group === group && command.label[target]).map((command) => ({
      ...command,
      text: command.label[target]!,
      visible: command.visibleLabel?.[target],
    })),
  );
}
