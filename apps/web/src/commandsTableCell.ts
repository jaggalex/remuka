import type { IconName } from "@remo/ui";
import type { TranslationKey } from "./i18n";

type AxisKind = "row" | "column";
type TableCellAction =
  | { kind: "insert"; axis: AxisKind; side: "before" | "after" }
  | { kind: "duplicate"; axis: AxisKind }
  | { kind: "merge" | "split" };

export interface TableCellCommand {
  id: string;
  label: TranslationKey;
  icon: IconName;
  action: TableCellAction;
}

export const TABLE_CELL_COMMANDS: readonly TableCellCommand[] = [
  { id: "table.cell.insertAbove", label: "section.axis.insertAbove", icon: "plus", action: { kind: "insert", axis: "row", side: "before" } },
  { id: "table.cell.insertBelow", label: "section.axis.insertBelow", icon: "plus", action: { kind: "insert", axis: "row", side: "after" } },
  { id: "table.cell.insertLeft", label: "section.axis.insertLeft", icon: "plus", action: { kind: "insert", axis: "column", side: "before" } },
  { id: "table.cell.insertRight", label: "section.axis.insertRight", icon: "plus", action: { kind: "insert", axis: "column", side: "after" } },
  { id: "table.cell.duplicateRow", label: "section.axis.duplicateRow", icon: "duplicate", action: { kind: "duplicate", axis: "row" } },
  { id: "table.cell.duplicateColumn", label: "section.axis.duplicateColumn", icon: "duplicate", action: { kind: "duplicate", axis: "column" } },
  { id: "table.cell.merge", label: "section.cell.merge", icon: "table", action: { kind: "merge" } },
  { id: "table.cell.split", label: "section.cell.split", icon: "table", action: { kind: "split" } },
];
