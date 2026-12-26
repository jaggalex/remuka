import { layoutTable, tableHitAt } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { tableCellRangeIds, tableCellSelection, type TableCellRef, type TableCellSelection } from "./tableCellSelection";

/** The table cell under a world point, or null when the point is not over a table. */
export function tableCellAtPoint(
  world: { x: number; y: number },
  widgets: readonly Widget[],
): { frame: Widget; cell: TableCellRef | null } | null {
  for (const frame of [...widgets].reverse()) {
    if (frame.type !== "frame" || frame.layout?.kind !== "table") continue;
    if (frame.layout.active === false) continue;
    const grid = layoutTable(frame, widgets);
    if (!grid) continue;
    const hit = tableHitAt(grid, world);
    if (!hit) continue;
    if (hit.kind === "cell") {
      return { frame, cell: { rowId: hit.rowId, columnId: hit.columnId } };
    }
    return { frame, cell: null };
  }
  return null;
}

/**
 * The chosen cells, when they have a menu of their own. It only writes, so a reader and a
 * locked table get the table's menu instead (ADR-364 §2).
 */
export function cellsWithMenu(widgets: readonly Widget[], readOnly: boolean): TableCellSelection | null {
  const selection = readOnly ? null : tableCellSelection();
  const table = selection && widgets.find((widget) => widget.id === selection.frameId);
  return table && table.layout?.kind === "table" && !table.locked ? selection : null;
}

/** This cell belongs to the chosen range of this table. */
export function inCellRange(frame: Widget, selection: TableCellSelection, cell: TableCellRef): boolean {
  if (selection.frameId !== frame.id || frame.layout?.kind !== "table") return false;
  return tableCellRangeIds(frame.layout, selection.anchor, selection.focus)
    .some((entry) => entry.rowId === cell.rowId && entry.columnId === cell.columnId);
}
