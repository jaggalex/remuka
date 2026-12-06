import {
  headerLineHeight,
  headerText,
  ink as inkOn,
  inkFor,
  tableCellBorder,
  tableHeaderTextStyle,
  TABLE_HEADER_PADDING,
  type TableBorder,
  type Widget,
} from "@remo/model";
import type { DeckPaint } from "./deck";
import { groundOfWidget } from "./ground";
import type { CanvasPalette } from "./palette";
import { fillWithHalo } from "./textPaint";
import {
  cellFill,
  columnHeaderRect,
  cornerRect,
  layoutTable,
  rowHeaderRect,
} from "./table";

/**
 * Paint the grid of a section table (ADR-196, ADR-199).
 *
 * The table is content, not chrome: it is painted in the board layer after the frame's
 * own plate and before its children, so the notes sit inside the cells and the frame
 * title stays above. Fills are the named overrides; an absent fill leaves the frame's
 * panel showing.
 */

/**
 * The fill a table header band is painted with, by axis (ADR-196, ADR-267).
 *
 * The painter and the DOM field over the header both ask here, so the field opens in the
 * ink of the band the text is painted on, not in the theme's (ADR-273 §2.4).
 */
export function tableHeaderGround(
  frame: Widget,
  kind: "column" | "row",
  axisId: string,
  palette: CanvasPalette,
  fallback = palette.tableHead,
): string {
  const appearance = frame.layout?.kind === "table" ? frame.layout.appearance : undefined;
  const own = kind === "column" ? appearance?.columns?.[axisId] : appearance?.rows?.[axisId];
  return own ?? appearance?.headers ?? appearance?.table ?? fallback;
}

/** A title shortened until it fits in one line, with an ellipsis. */
function fitHeaderText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text.length;
  while (cut > 0 && ctx.measureText(`${text.slice(0, cut)}…`).width > maxWidth) cut -= 1;
  return cut > 0 ? `${text.slice(0, cut)}…` : "…";
}

/** Word-wrapped header text, with a hard break for a word wider than the cell. */
function wrapHeaderText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    let line = "";
    const push = (value: string) => {
      if (value) lines.push(value);
    };
    for (const word of paragraph.split(" ").filter(Boolean)) {
      let rest = word;
      while (rest) {
        const candidate = line ? `${line} ${rest}` : rest;
        if (ctx.measureText(candidate).width <= maxWidth) {
          line = candidate;
          rest = "";
          continue;
        }
        if (line) {
          push(line);
          line = "";
          continue;
        }
        let cut = rest.length;
        while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut -= 1;
        push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
    }
    push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = fitHeaderText(ctx, `${kept[maxLines - 1]}…`, maxWidth);
  return kept;
}

export function drawTable(
  ctx: CanvasRenderingContext2D,
  frame: Widget,
  widgets: readonly Widget[],
  zoom: number,
  palette: CanvasPalette,
  fontFamily: string,
  deck?: DeckPaint,
): void {
  const layout = frame.layout;
  if (layout?.kind !== "table" || layout.active === false) return;
  const grid = layoutTable(frame, widgets);
  if (!grid) return;

  const appearance = layout.appearance;
  // The body the table stands on, then its own fills: every line and header takes the ink
  // of the surface it is actually painted on (ADR-273 §2.1).
  const body = groundOfWidget(frame, palette, { deck });
  const headerFill = appearance?.headers ?? appearance?.table ?? deck?.surface ?? palette.tableHead;
  const tableFill = appearance?.table;
  const tableGround = tableFill ?? body;
  const line = 1 / zoom;
  const headerStyle = tableHeaderTextStyle(layout);
  // The mockup's default header is bold 700; an explicit weight still wins, and a
  // header written before this change keeps its own appearance.
  const explicitWeight = layout.appearance?.headerText?.weight;
  const headerWeight =
    explicitWeight === "bold"
      ? 700
      : explicitWeight === "medium"
        ? 500
        : explicitWeight === "regular"
          ? 400
          : 700;
  const headerFont = `${headerStyle.italic ? "italic " : ""}${headerWeight} ${headerStyle.size}px ${fontFamily}`;
  const haloWidth = 1.5 / zoom;
  const headerLine = headerLineHeight(headerStyle.size);
  const borders = appearance?.borders;
  const stroke = (border: TableBorder | undefined, fallback: string, fallbackWidth = 1) => {
    if (border?.style === "none") return false;
    ctx.strokeStyle = border?.color ?? fallback;
    ctx.lineWidth = (border?.width ?? fallbackWidth) / zoom;
    ctx.setLineDash(border?.style === "dashed" ? [4 / zoom, 3 / zoom] : []);
    return true;
  };
  const resetStroke = () => {
    ctx.setLineDash([]);
    ctx.lineWidth = line;
  };

  ctx.save();
  ctx.lineWidth = line;
  ctx.textBaseline = "middle";

  if (tableFill) {
    ctx.fillStyle = tableFill;
    ctx.fillRect(grid.origin.x, grid.origin.y, grid.width, grid.height);
  }

  // Column headers, row headers and the empty corner.
  for (const column of grid.columns) {
    const rect = columnHeaderRect(grid, column.axis.id)!;
    ctx.fillStyle = appearance?.columns?.[column.axis.id] ?? headerFill;
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    const headerGround = tableHeaderGround(frame, "column", column.axis.id, palette, headerFill);
    const border =
      borders?.columns?.[column.axis.id] ?? borders?.headers ?? borders?.table;
    if (stroke(border, inkOn(headerGround, "line"))) {
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }
    resetStroke();

    const text = headerText(column.axis.title);
    const headerInk = inkFor(headerGround, headerStyle.color);
    ctx.fillStyle = headerInk.color;
    ctx.font = headerFont;
    if (column.axis.vertical) {
      ctx.save();
      ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      // Explicit lines stack across the column; each line is shortened only when it
      // cannot fit the band (ADR-217).
      const lineHeight = headerLine;
      const lines = text.split("\n");
      lines.forEach((line, index) =>
        fillWithHalo(
          ctx,
          fitHeaderText(ctx, line, rect.height - TABLE_HEADER_PADDING * 2),
          0,
          (index - (lines.length - 1) / 2) * lineHeight,
          headerInk.halo,
          haloWidth,
        ),
      );
      ctx.restore();
    } else {
      const lineHeight = headerLine;
      const maxLines = Math.max(
        1,
        Math.floor((rect.height - TABLE_HEADER_PADDING * 2) / lineHeight),
      );
      const lines = wrapHeaderText(
        ctx,
        text,
        rect.width - TABLE_HEADER_PADDING * 2,
        maxLines,
      );
      const total = lines.length * lineHeight;
      const start = rect.y + (rect.height - total) / 2 + lineHeight / 2;
      ctx.textAlign = headerStyle.align;
      const textX =
        headerStyle.align === "center"
          ? rect.x + rect.width / 2
          : headerStyle.align === "right"
            ? rect.x + rect.width - TABLE_HEADER_PADDING
            : rect.x + TABLE_HEADER_PADDING;
      lines.forEach((line, index) =>
        fillWithHalo(ctx, line, textX, start + index * lineHeight, headerInk.halo, haloWidth),
      );
    }
  }

  for (const row of grid.rows) {
    const rect = rowHeaderRect(grid, row.axis.id)!;
    ctx.fillStyle = appearance?.rows?.[row.axis.id] ?? headerFill;
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    const rowGround = tableHeaderGround(frame, "row", row.axis.id, palette, headerFill);
    const border = borders?.rows?.[row.axis.id] ?? borders?.headers ?? borders?.table;
    if (stroke(border, inkOn(rowGround, "line"))) {
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }
    resetStroke();
    const rowInk = inkFor(rowGround, headerStyle.color);
    ctx.fillStyle = rowInk.color;
    ctx.font = headerFont;
    const text = headerText(row.axis.title);
    if (row.axis.vertical) {
      ctx.save();
      ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const lineHeight = headerLine;
      const lines = text.split("\n");
      lines.forEach((line, index) =>
        fillWithHalo(
          ctx,
          fitHeaderText(ctx, line, rect.height - TABLE_HEADER_PADDING * 2),
          0,
          (index - (lines.length - 1) / 2) * lineHeight,
          rowInk.halo,
          haloWidth,
        ),
      );
      ctx.restore();
    } else {
      const lineHeight = headerLine;
      const maxLines = Math.max(
        1,
        Math.floor((rect.height - TABLE_HEADER_PADDING * 2) / lineHeight),
      );
      const lines = wrapHeaderText(
        ctx,
        text,
        rect.width - TABLE_HEADER_PADDING * 2,
        maxLines,
      );
      const total = lines.length * lineHeight;
      const start = rect.y + (rect.height - total) / 2 + lineHeight / 2;
      ctx.textAlign = headerStyle.align;
      const textX =
        headerStyle.align === "center"
          ? rect.x + rect.width / 2
          : headerStyle.align === "right"
            ? rect.x + rect.width - TABLE_HEADER_PADDING
            : rect.x + TABLE_HEADER_PADDING;
      lines.forEach((line, index) =>
        fillWithHalo(ctx, line, textX, start + index * lineHeight, rowInk.halo, haloWidth),
      );
    }
  }

  const corner = cornerRect(grid);
  ctx.fillStyle = headerFill;
  ctx.fillRect(corner.x, corner.y, corner.width, corner.height);
  if (stroke(borders?.headers ?? borders?.table, inkOn(headerFill, "line"))) {
    ctx.strokeRect(corner.x, corner.y, corner.width, corner.height);
  }
  resetStroke();

  for (const cell of grid.cells) {
    const fill = cellFill(frame, cell.rowId, cell.columnId);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillRect(cell.rect.x, cell.rect.y, cell.rect.width, cell.rect.height);
    }
    const border = tableCellBorder(layout, cell.rowId, cell.columnId);
    if (stroke(border, inkOn(fill ?? tableGround, "line"))) {
      ctx.strokeRect(cell.rect.x, cell.rect.y, cell.rect.width, cell.rect.height);
    }
    resetStroke();
  }

  // The outer edge is the object's ink at 1.5 px, stronger than the inner grid, so a
  // table reads as one object; a table-level border replaces that emphasis (ADR-208).
  if (stroke(borders?.table, inkOn(tableGround, "lineStrong"), 1.5)) {
    ctx.strokeRect(grid.origin.x, grid.origin.y, grid.width, grid.height);
  }
  ctx.restore();
}
