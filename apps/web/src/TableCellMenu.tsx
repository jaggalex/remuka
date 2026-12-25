import { executePartCommand, recordPartTarget } from "./selection-ui/commandExecution";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import { mergeCells, splitCell } from "@remo/doc";
import { layoutTable, tableCellAt, type Camera } from "@remo/canvas";
import type { Widget } from "@remo/model";
import type { ContextTarget } from "./canvasTargets";
import { ContextMenu, type MenuState } from "./ContextMenu";
import { TABLE_CELL_COMMANDS } from "./commandsTableCell";
import { configuredMenuGroups } from "./selection-ui/menuRows";
import { useI18n } from "./i18n";
import { multiSelecting } from "./multiSelect";
import { cellsWithMenu } from "./tableCellPoint";
import { duplicateAxisNear, insertAxisNear, mergeFailureText } from "./tableActions";
import {
  clearTableCellSelection,
  tableCellRangeIds,
  type TableCellSelection,
} from "./tableCellSelection";

/**
 * The cell menu and its keyboard entry (ADR-204).
 *
 * Right-click or Shift+F10 on a selected cell opens the same commands the header menu
 * and the panel call: insert and duplicate an axis, merge or split the range. It lives
 * outside the canvas so the gesture machine stays about objects and cells.
 */
export interface TableCellMenuState {
  point: { x: number; y: number } | null;
  openForTarget: (target: ContextTarget, x: number, y: number) => boolean;
  close: () => void;
}

export function useTableCellMenu(
  widgets: Widget[],
  camera: Camera,
  viewport: { width: number; height: number },
  selectedIds: readonly string[],
  readOnly: boolean,
): TableCellMenuState {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      const selection = cellsWithMenu(widgets, readOnly);
      if (!selection) return;
      const frame = widgets.find((widget) => widget.id === selection.frameId);
      const grid = frame ? layoutTable(frame, widgets) : null;
      const cell = grid
        ? tableCellAt(grid, selection.anchor.rowId, selection.anchor.columnId)
        : null;
      if (!cell) return;
      event.preventDefault();
      setPoint({
        x: (cell.rect.x + cell.rect.width / 2 - camera.x) * camera.zoom + viewport.width / 2,
        y: (cell.rect.y + cell.rect.height / 2 - camera.y) * camera.zoom + viewport.height / 2,
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [widgets, camera, viewport, readOnly]);

  const openForTarget = (target: ContextTarget, x: number, y: number): boolean => {
    // Taps choose whole objects then, and so does a long touch (ADR-364 §4).
    if (multiSelecting()) return false;
    const tableId = cellsWithMenu(widgets, readOnly)?.frameId;
    const onTable =
      tableId !== undefined &&
      selectedIds.length === 1 &&
      selectedIds[0] === tableId &&
      target.kind === "selection" &&
      target.ids.length === 1 &&
      target.ids[0] === tableId;
    if (!onTable) return false;
    setPoint({ x, y });
    return true;
  };

  const close = useCallback(() => setPoint(null), []);
  return { point, openForTarget, close };
}

export function TableCellMenu({
  board,
  widgets,
  selection,
  point,
  onClose,
  onNotice,
}: {
  board: BoardDocument;
  widgets: Widget[];
  selection: TableCellSelection;
  point: { x: number; y: number };
  onClose: () => void;
  onNotice?: (text: string) => void;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const table = board.readWidget(selection.frameId)?.layout;
    const range = table?.kind === "table" ? tableCellRangeIds(table, selection.anchor, selection.focus) : [];
    if (range.length) recordPartTarget(board, "table.cell", range.length);
  }, [board, selection, point]);
  const now = useRef({ widgets, onNotice });
  now.current = { widgets, onNotice };
  // The menu is what it was when it opened: another person's edit neither redraws it nor
  // moves the focus. It closes when there is no such cell to act on (ADR-364 §6).
  const table = widgets.find((widget) => widget.id === selection.frameId);
  const usable = table?.layout?.kind === "table" && !table.locked
    && tableCellRangeIds(table.layout, selection.anchor, selection.focus).length > 0;
  useEffect(() => {
    if (!usable) onClose();
  }, [usable, onClose]);
  const state = useMemo<MenuState | null>(() => {
    const frame = now.current.widgets.find((widget) => widget.id === selection.frameId);
    const layout = frame?.layout?.kind === "table" ? frame.layout : null;
    if (!usable || !frame || !layout) return null;

    const grid = layoutTable(frame, now.current.widgets);
    const range = tableCellRangeIds(layout, selection.anchor, selection.focus);
    const anchorCell = grid
      ? tableCellAt(grid, selection.anchor.rowId, selection.anchor.columnId)
      : null;
    const merged = Boolean(anchorCell && (anchorCell.rowSpan > 1 || anchorCell.columnSpan > 1));
    const groups = configuredMenuGroups("table.cell", (id) => {
      const command = TABLE_CELL_COMMANDS.find((entry) => entry.id === id);
      if (!command) return null;
      const operation = command.action;
      if (operation.kind === "split" && !merged) return null;
      if (operation.kind === "merge" && (merged || range.length <= 1)) return null;

      return {
        commandId: command.id,
        icon: command.icon,
        label: t(command.label),
        action: () => executePartCommand(board, "table.cell", id, () => {
          if (operation.kind === "insert" || operation.kind === "duplicate") {
            const row = operation.axis === "row";
            const axisId = row ? selection.anchor.rowId : selection.anchor.columnId;
            const live = board.readWidget(frame.id)?.layout;
            const axes = live?.kind === "table" ? live : layout;
            const n = (row ? axes.rows.length : axes.columns.length) + 1;
            const title = t(row ? "section.axis.placeholderRow" : "section.axis.placeholderColumn", { n });
            if (operation.kind === "insert") {
              insertAxisNear(board, frame.id, operation.axis, axisId, operation.side, title);
            } else {
              duplicateAxisNear(board, frame.id, operation.axis, axisId, title);
            }
          } else if (operation.kind === "split") {
            splitCell(board, frame.id, selection.anchor.rowId, selection.anchor.columnId);
          } else {
            const result = mergeCells(board, frame.id, range);
            if (result.ok) clearTableCellSelection();
            else now.current.onNotice?.(mergeFailureText(t, result.reason));
          }
        }, "menu", range.length),
      };
    }, t);
    return { ...point, title: t("section.cell.range"), groups };
  }, [board, point, selection, t, usable]);

  return <ContextMenu state={state} onClose={onClose} />;
}
