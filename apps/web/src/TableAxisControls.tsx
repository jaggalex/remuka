import { useEffect, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import { addAxis, setAxisSize, tableLayoutOf } from "@remo/doc";
import { layoutTable, pick, type Camera, type TableGrid } from "@remo/canvas";
import { clampAxisSize, type Widget } from "@remo/model";
import { Icon } from "@remo/ui";
import { handOver } from "./handOver";
import { hitTolerance } from "./hitTolerance";
import { useI18n } from "./i18n";
import { executePartCommand } from "./selection-ui/commandExecution";
import { TableBandCorner } from "./TableBandCorner";
import { TOUCH_SLOP } from "./touchPress";

type AxisKind = "column" | "row";

/** Screen gap between a table edge and its quiet "+ Column" / "+ Row" pills. */
const EDGE_GAP = 8;
/** Half-width of the invisible strip that resizes an axis on a header boundary. */
const HANDLE_HALF = hitTolerance("axis", "mouse");
const KEY_STEP = 8;
const KEY_STEP_LARGE = 40;

interface Drag {
  frameId: string;
  axisId: string;
  kind: AxisKind;
  start: number;
  from: number;
  size: number;
}

/**
 * On-canvas axis actions of a table section (ADR-196, ADR-201; T5, T13).
 *
 * A selected table gets quiet "+ Column" / "+ Row" pills at its right and bottom edges
 * and a small "+" over every header boundary, which inserts an axis there. Every header
 * boundary also carries a resize handle: dragging it sets a manual pixel size, a double
 * click or Delete returns the axis to Auto. They call the same document commands as the
 * header menu and the section panel; this is a second place to reach them, not a second
 * mechanism.
 */
export function TableAxisControls({
  board,
  widgets,
  camera,
  viewport,
  readOnly,
  activeFrameIds,
  selectedAxis,
  onCreated,
  onNotice,
}: {
  board: BoardDocument;
  widgets: Widget[];
  camera: Camera;
  viewport: { width: number; height: number };
  readOnly: boolean;
  /** Tables whose section or axis is selected show their insert controls. */
  activeFrameIds: ReadonlySet<string>;
  selectedAxis: { frameId: string; axisId: string } | null;
  onCreated: (frameId: string, axisId: string) => void;
  onNotice?: (text: string) => void;
}) {
  const { t } = useI18n();
  const layerRef = useRef<HTMLDivElement | null>(null);
  /** Bare canvas beside the table: the outer boundary has no header on its other side. */
  const bareAt = (event: PointerEvent, layer: HTMLElement) => {
    const area = layer.getBoundingClientRect();
    const hit = pick(widgets, {
      x: camera.x + (event.clientX - area.left - viewport.width / 2) / camera.zoom,
      y: camera.y + (event.clientY - area.top - viewport.height / 2) / camera.zoom,
    }, (widget) => widget.type === "card" && Boolean(widget.parentId));
    return !hit || hit.type === "frame";
  };
  useFingerReach(layerRef, bareAt);
  const [nearAxis, setNearAxis] = useState<{ frameId: string; axisId: string } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const cancelResize = () => {
    dragRef.current = null;
    setDrag(null);
  };

  const toScreen = (x: number, y: number) => ({
    left: (x - camera.x) * camera.zoom + viewport.width / 2,
    top: (y - camera.y) * camera.zoom + viewport.height / 2,
  });

  const placeholder = (kind: AxisKind, n: number) =>
    t(kind === "column" ? "section.axis.placeholderColumn" : "section.axis.placeholderRow", {
      n,
    });

  const insert = (frameId: string, kind: AxisKind, beforeId?: string) => {
    const layout = tableLayoutOf(board, frameId);
    if (!layout) return;
    const axes = kind === "column" ? layout.columns : layout.rows;
    const created = executePartCommand(board, `table.${kind}`, beforeId ? "axis.insertBefore" : "axis.insertAfter", () => addAxis(board, frameId, kind, {
      title: placeholder(kind, axes.length === 0 ? 2 : axes.length + 1),
      firstTitle: placeholder(kind, 1),
      oppositeTitle: placeholder(kind === "column" ? "row" : "column", 1),
      ...(beforeId ? { beforeId } : {}),
    }), "bar");
    if (created) onCreated(frameId, created);
  };

  const commitSize = (frameId: string, axisId: string, kind: AxisKind, px: number) => {
    const layout = tableLayoutOf(board, frameId);
    const axis =
      kind === "column"
        ? layout?.columns.find((entry) => entry.id === axisId)
        : layout?.rows.find((entry) => entry.id === axisId);
    const wasAuto = !axis?.size || axis.size === "auto";
    executePartCommand(board, `table.${kind}`, "axis.size", () => setAxisSize(board, frameId, axisId, clampAxisSize(kind, px)), "bar");
    if (wasAuto) onNotice?.(t("section.size.autoResize.offToast"));
  };

  const tables: Array<{ frame: Widget; grid: TableGrid }> = [];
  for (const frame of widgets) {
    if (frame.type !== "frame" || frame.locked) continue;
    const grid = layoutTable(frame, widgets);
    if (grid) tables.push({ frame, grid });
  }
  if (readOnly || !tables.length) return null;

  return (
    <div ref={layerRef} className="table-axis-controls">
      {tables.map(({ frame, grid }) => {
        // Only the selected table exposes its boundary handles and insert pills:
        // every unselected table would otherwise add a row of invisible tab stops.
        if (!activeFrameIds.has(frame.id)) return null;
        const right = grid.origin.x + grid.width;
        const bottom = grid.origin.y + grid.height;
        const columnPill = toScreen(right, grid.origin.y);
        const rowPill = toScreen(grid.origin.x, bottom);
        const lastAxis = selectedAxis?.frameId === frame.id ? selectedAxis.axisId : null;
        const empty = grid.rows.length === 0 || grid.columns.length === 0;
        const near = (axisId: string | undefined) => nearAxis?.frameId === frame.id && nearAxis.axisId === axisId;
        const hoverAxis = (axisId: string, hovered: boolean) => setNearAxis(hovered ? { frameId: frame.id, axisId } : null);
        return (
          <div key={frame.id}>
            {grid.columns.map((column) => {
              const edge = toScreen(column.x + column.width, grid.origin.y);
              const live =
                drag && drag.frameId === frame.id && drag.axisId === column.axis.id
                  ? drag
                  : null;
              const name = column.axis.title || t("section.axis.untitled");
              return (
                <ResizeHandle
                  key={`w:${column.axis.id}`}
                  kind="column"
                  left={edge.left - HANDLE_HALF}
                  top={edge.top}
                  length={grid.headerHeight * camera.zoom}
                  value={Math.round(column.width)}
                  label={t("section.size.handleColumn", { name })}
                  hint={t("section.size.handleHint")}
                  active={activeFrameIds.has(frame.id)}
                  preview={live ? t("section.size.px", { n: live.size }) : null}
                  onHover={hovered => hoverAxis(column.axis.id, hovered)}
                  onStart={(clientX) => {
                    const next: Drag = {
                      frameId: frame.id,
                      axisId: column.axis.id,
                      kind: "column",
                      start: clientX,
                      from: column.width,
                      size: Math.round(column.width),
                    };
                    dragRef.current = next;
                    setDrag(next);
                  }}
                  onMove={(clientX) => {
                    const current = dragRef.current;
                    if (!current) return;
                    const size = clampAxisSize(
                      "column",
                      current.from + (clientX - current.start) / camera.zoom,
                    );
                    dragRef.current = { ...current, size };
                    setDrag(dragRef.current);
                  }}
                  onCancel={cancelResize}
                  onEnd={() => {
                    const current = dragRef.current;
                    dragRef.current = null;
                    setDrag(null);
                    if (current && current.size !== Math.round(current.from)) {
                      commitSize(frame.id, column.axis.id, "column", current.size);
                    }
                  }}
                  onStep={(delta) =>
                    commitSize(frame.id, column.axis.id, "column", column.width + delta)
                  }
                  onAuto={() => setAxisSize(board, frame.id, column.axis.id, "auto")}
                />
              );
            })}
            {grid.rows.map((row) => {
              const edge = toScreen(grid.origin.x, row.y + row.height);
              const live =
                drag && drag.frameId === frame.id && drag.axisId === row.axis.id ? drag : null;
              const name = row.axis.title || t("section.axis.untitled");
              return (
                <ResizeHandle
                  key={`h:${row.axis.id}`}
                  kind="row"
                  left={edge.left}
                  top={edge.top - HANDLE_HALF}
                  length={grid.headerWidth * camera.zoom}
                  value={Math.round(row.height)}
                  label={t("section.size.handleRow", { name })}
                  hint={t("section.size.handleHint")}
                  active={activeFrameIds.has(frame.id)}
                  preview={live ? t("section.size.px", { n: live.size }) : null}
                  onHover={hovered => hoverAxis(row.axis.id, hovered)}
                  onStart={(clientY) => {
                    const next: Drag = {
                      frameId: frame.id,
                      axisId: row.axis.id,
                      kind: "row",
                      start: clientY,
                      from: row.height,
                      size: Math.round(row.height),
                    };
                    dragRef.current = next;
                    setDrag(next);
                  }}
                  onMove={(clientY) => {
                    const current = dragRef.current;
                    if (!current) return;
                    const size = clampAxisSize(
                      "row",
                      current.from + (clientY - current.start) / camera.zoom,
                    );
                    dragRef.current = { ...current, size };
                    setDrag(dragRef.current);
                  }}
                  onCancel={cancelResize}
                  onEnd={() => {
                    const current = dragRef.current;
                    dragRef.current = null;
                    setDrag(null);
                    if (current && current.size !== Math.round(current.from)) {
                      commitSize(frame.id, row.axis.id, "row", current.size);
                    }
                  }}
                  onStep={(delta) => commitSize(frame.id, row.axis.id, "row", row.height + delta)}
                  onAuto={() => setAxisSize(board, frame.id, row.axis.id, "auto")}
                />
              );
            })}

            {drag?.frameId === frame.id && (
              <div
                className={`table-resize-guide is-${drag.kind}`}
                aria-hidden="true"
                style={(() => {
                  if (drag.kind === "column") {
                    const column = grid.columns.find((entry) => entry.axis.id === drag.axisId);
                    const at = toScreen((column?.x ?? 0) + drag.size, grid.origin.y);
                    return { left: at.left, top: at.top, height: grid.height * camera.zoom };
                  }
                  const row = grid.rows.find((entry) => entry.axis.id === drag.axisId);
                  const at = toScreen(grid.origin.x, (row?.y ?? 0) + drag.size);
                  return { left: at.left, top: at.top, width: grid.width * camera.zoom };
                })()}
              />
            )}

            <>
                {grid.columns.slice(1).map((column, index) => {
                  const at = toScreen(column.x, grid.origin.y);
                  const previous = grid.columns[index]!;
                  return (
                    <button
                      key={`ic:${column.axis.id}`}
                      type="button"
                      className="table-insert"
                      data-reveal={near(previous.axis.id) || undefined}
                      style={{ left: at.left, top: at.top - EDGE_GAP - 10 }}
                      aria-label={t("section.edge.insertColumn", {
                        a: previous.axis.title || t("section.axis.untitled"),
                        b: column.axis.title || t("section.axis.untitled"),
                      })}
                      title={t("section.edge.insertColumn", {
                        a: previous.axis.title || t("section.axis.untitled"),
                        b: column.axis.title || t("section.axis.untitled"),
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        insert(frame.id, "column", column.axis.id);
                      }}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  );
                })}
                {grid.rows.slice(1).map((row, index) => {
                  const at = toScreen(grid.origin.x, row.y);
                  const previous = grid.rows[index]!;
                  return (
                    <button
                      key={`ir:${row.axis.id}`}
                      type="button"
                      className="table-insert"
                      data-reveal={near(previous.axis.id) || undefined}
                      style={{ left: at.left - EDGE_GAP - 10, top: at.top }}
                      aria-label={t("section.edge.insertRow", {
                        a: previous.axis.title || t("section.axis.untitled"),
                        b: row.axis.title || t("section.axis.untitled"),
                      })}
                      title={t("section.edge.insertRow", {
                        a: previous.axis.title || t("section.axis.untitled"),
                        b: row.axis.title || t("section.axis.untitled"),
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        insert(frame.id, "row", row.axis.id);
                      }}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="table-edge-add is-column"
                  data-reveal={empty || lastAxis === grid.columns.at(-1)?.axis.id || near(grid.columns.at(-1)?.axis.id) || undefined}
                  style={{
                    left: columnPill.left + EDGE_GAP,
                    top: columnPill.top,
                    height: grid.headerHeight * camera.zoom,
                  }}
                  aria-label={t("section.edge.addColumn")}
                  title={t("section.edge.addColumn")}
                  onClick={(event) => {
                    event.stopPropagation();
                    insert(frame.id, "column");
                  }}
                >
                  <Icon name="plus" size={14} />
                  <span>{t("section.axes.addColumn")}</span>
                </button>
                <button
                  type="button"
                  className="table-edge-add is-row"
                  data-reveal={empty || lastAxis === grid.rows.at(-1)?.axis.id || near(grid.rows.at(-1)?.axis.id) || undefined}
                  style={{
                    left: rowPill.left,
                    top: rowPill.top + EDGE_GAP,
                    width: grid.headerWidth * camera.zoom,
                  }}
                  aria-label={t("section.edge.addRow")}
                  title={t("section.edge.addRow")}
                  onClick={(event) => {
                    event.stopPropagation();
                    insert(frame.id, "row");
                  }}
                >
                  <Icon name="plus" size={14} />
                  <span>{t("section.axes.addRow")}</span>
                </button>
            </>
            <TableBandCorner
              board={board}
              frame={frame}
              grid={grid}
              camera={camera}
              viewport={viewport}
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * The boundary takes a finger that starts beside it (ADR-365 §6).
 *
 * The strip stays 8 px, so a mouse finds everything where it was. A finger or a pen that
 * lands on a header near a boundary may still be a tap on that header; once it travels
 * along the axis, the press goes to the boundary. A header keeps its middle half: at 40 %
 * a column is 48 px wide and two 44 px zones would leave it nothing. Outside the table
 * only the selected one answers, and only over bare canvas.
 */
function useFingerReach(
  layerRef: React.RefObject<HTMLDivElement | null>,
  bareAt: (event: PointerEvent, layer: HTMLElement) => boolean,
) {
  const bare = useRef(bareAt);
  bare.current = bareAt;
  useEffect(() => {
    let press: { event: PointerEvent; strip: Element; column: boolean } | null = null;
    const down = (event: PointerEvent) => {
      press = null;
      if (event.pointerType === "mouse" || !(event.target instanceof Element)) return;
      // A board without a table has no layer, and most presses land on such a board.
      const layer = layerRef.current;
      if (!layer) return;
      const header = event.target.closest(".table-header")?.getBoundingClientRect();
      // Beyond the last boundary there is the pill that adds an axis, and then the canvas.
      const outside = event.target.closest(".table-edge-add") ||
        (event.target.matches("canvas.layer") && bare.current(event, layer));
      if (!header && !outside) return;
      let nearest = hitTolerance("axis", event.pointerType);
      for (const strip of layer.querySelectorAll(".table-resize")) {
        const area = strip.getBoundingClientRect();
        const column = strip.classList.contains("is-column");
        if (!header && !strip.hasAttribute("data-active")) continue;
        const along = column ? event.clientY : event.clientX;
        if (along < (column ? area.top : area.left) || along > (column ? area.bottom : area.right)) continue;
        const middle = column ? area.left + area.width / 2 : area.top + area.height / 2;
        const distance = Math.abs((column ? event.clientX : event.clientY) - middle);
        const room = header ? (column ? header.width : header.height) / 4 : Infinity;
        if (distance > Math.min(nearest, room)) continue;
        nearest = distance;
        press = { event, strip, column };
      }
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== press?.event.pointerId) return;
      const { event: start, strip, column } = press;
      const dx = Math.abs(event.clientX - start.clientX);
      const dy = Math.abs(event.clientY - start.clientY);
      if (Math.hypot(dx, dy) <= TOUCH_SLOP) return;
      press = null;
      if (column ? dx < dy : dy < dx) return;
      event.stopPropagation();
      // What the finger landed on drops the press, as it does when the system takes a touch.
      start.target?.dispatchEvent(new PointerEvent("pointercancel", {
        pointerId: start.pointerId, pointerType: start.pointerType, bubbles: true,
      }));
      handOver(start, strip);
      strip.dispatchEvent(new PointerEvent("pointermove", {
        pointerId: event.pointerId, pointerType: event.pointerType, bubbles: true,
        clientX: event.clientX, clientY: event.clientY,
      }));
    };
    const drop = () => {
      press = null;
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", drop, true);
    window.addEventListener("pointercancel", drop, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", drop, true);
    };
  }, [layerRef]);
}

/**
 * One header boundary: a pointer strip and a keyboard separator in one element, so
 * the person who cannot drag still has the same control (WAI-ARIA window splitter).
 */
function ResizeHandle({
  kind,
  left,
  top,
  length,
  value,
  label,
  hint,
  active,
  preview,
  onHover,
  onStart,
  onMove,
  onEnd,
  onCancel,
  onStep,
  onAuto,
}: {
  kind: AxisKind;
  left: number;
  top: number;
  length: number;
  value: number;
  label: string;
  hint: string;
  /** The table is selected, so its outer boundary may take a finger from the canvas. */
  active: boolean;
  preview: string | null;
  onHover: (hovered: boolean) => void;
  onStart: (at: number) => void;
  onMove: (at: number) => void;
  onEnd: () => void;
  /** The system or a second finger took the pointer away: nothing is stored. */
  onCancel: () => void;
  onStep: (delta: number) => void;
  onAuto: () => void;
}) {
  /** The pointer that drags this boundary. */
  const held = useRef<number | null>(null);
  const coordinate = (event: { clientX: number; clientY: number }) =>
    kind === "column" ? event.clientX : event.clientY;
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={kind === "column" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-description={hint}
      aria-valuenow={value}
      title={label}
      className={`table-resize is-${kind}`}
      data-active={active || undefined}
      style={
        kind === "column"
          ? { left, top, width: HANDLE_HALF * 2, height: length }
          : { left, top, height: HANDLE_HALF * 2, width: length }
      }
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* no active pointer (automation) */
        }
        held.current = event.pointerId;
        onStart(coordinate(event));
      }}
      onPointerMove={(event) => {
        if (held.current === event.pointerId) onMove(coordinate(event));
      }}
      onPointerUp={(event) => {
        if (held.current !== event.pointerId) return;
        held.current = null;
        onEnd();
      }}
      onPointerCancel={() => {
        held.current = null;
        onCancel();
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onAuto();
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
        const back = kind === "column" ? "ArrowLeft" : "ArrowUp";
        const forward = kind === "column" ? "ArrowRight" : "ArrowDown";
        if (event.key === back || event.key === forward) {
          event.preventDefault();
          event.stopPropagation();
          onStep(event.key === forward ? step : -step);
        } else if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          onAuto();
        }
      }}
    >
      {preview && <span className="table-resize-value">{preview}</span>}
    </div>
  );
}
