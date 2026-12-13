import { cellRect, columnHeaderRect, layoutTable, rowHeaderRect } from "@remo/canvas";
import type { Rect, Widget } from "@remo/model";

/** Table slides and personal tours include both axis labels in the fitted area. */
export function presentationCell(
  slide: Widget,
  widgets: Widget[],
  cell: {rowId:string; columnId:string},
): { box: Rect; focus: Rect } | null {
  if (slide.layout?.kind !== "table" || slide.layout.active === false) return null;
  const grid = layoutTable(slide, widgets);
  if (!grid) return null;
  const focus = cellRect(grid, cell.rowId, cell.columnId);
  if (!focus) return null;
  const frames = [focus, columnHeaderRect(grid, cell.columnId), rowHeaderRect(grid, cell.rowId)]
    .filter((rect): rect is Rect => Boolean(rect));
  const x = Math.min(...frames.map(rect => rect.x));
  const y = Math.min(...frames.map(rect => rect.y));
  const right = Math.max(...frames.map(rect => rect.x + rect.width));
  const bottom = Math.max(...frames.map(rect => rect.y + rect.height));
  return { box: { x, y, width: right - x, height: bottom - y }, focus };
}
