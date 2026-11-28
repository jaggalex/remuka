import type { IconName } from "@remo/ui";
import type { TranslationKey } from "./i18n";

type Target = "card" | "cell" | "kanban";
type Group = "main" | "edit" | "danger";
function entry(id: string, target: Target, group: Group, label: TranslationKey, icon: IconName) {
  return { id, target, group, label, icon };
}

/**
 * Commands on a kanban's card, cell or whole board, rather than on the canvas selection.
 * Column and swimlane commands are axes, shared with the table (`commandsAxis.ts`, ADR-324).
 */
export const KANBAN_COMMANDS = [
  entry("kanban.card.add", "cell", "main", "menu.addCard", "plus"),
  entry("kanban.column.add", "kanban", "edit", "menu.addColumn", "plus"),
  entry("kanban.lane.add", "kanban", "edit", "menu.addSwimlane", "plus"),
  entry("kanban.card.copy", "card", "main", "menu.copy", "copy"),
  entry("kanban.card.duplicate", "card", "main", "menu.duplicate", "duplicate"),
  entry("kanban.card.color", "card", "edit", "menu.cardColour", "palette"),
  entry("kanban.card.delete", "card", "danger", "menu.deleteCard", "trash"),
];
export type KanbanCommand = (typeof KANBAN_COMMANDS)[number];
