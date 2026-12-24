import type { IconName } from "@remo/ui";
import type { TranslationKey } from "./i18n";

type Target = "cell" | "kanban";
type Group = "main" | "edit";
function entry(id: string, target: Target, group: Group, label: TranslationKey, icon: IconName) {
  return { id, target, group, label, icon };
}

/**
 * Commands on a kanban's cell or whole board, rather than on the canvas selection. A card is
 * an object with the object menu (ADR-364 §5).
 * Column and swimlane commands are axes, shared with the table (`commandsAxis.ts`, ADR-324).
 */
export const KANBAN_COMMANDS = [
  entry("kanban.card.add", "cell", "main", "menu.addCard", "plus"),
  entry("kanban.column.add", "kanban", "edit", "menu.addColumn", "plus"),
  entry("kanban.lane.add", "kanban", "edit", "menu.addSwimlane", "plus"),
  entry("kanban.menu", "cell", "edit", "menu.wholeKanban", "kanban"),
];
export type KanbanCommand = (typeof KANBAN_COMMANDS)[number];
