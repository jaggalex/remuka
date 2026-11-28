import type { BoardDocument } from "@remo/doc";
import { executePartCommand } from "./selection-ui/commandExecution";
import type { CSSProperties } from "react";
import { cellAt, kanbanAddCardRows, type Camera, type KanbanLayout } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { Button } from "@remo/ui";
import type { ContextTarget } from "./canvasTargets";
import { useI18n } from "./i18n";

/** The same add-card command is available under the cards and in the cell menu. */
export function KanbanAddCardLayer({
  board, layouts, camera, viewport, pointer, selectedIds, resolve, onAdd, onMenu,
}: {
  board: BoardDocument;
  layouts: ReadonlyMap<string, KanbanLayout>;
  camera: Camera;
  viewport: { width: number; height: number };
  pointer: { x: number; y: number } | null;
  selectedIds: readonly string[];
  resolve: (id: string) => Widget | undefined;
  onAdd: (kanbanId: string, columnId: string, swimlaneId: string) => void;
  onMenu: (target: ContextTarget, point: { x: number; y: number; world: { x: number; y: number } }) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="kanban-add-cards">
      {[...layouts].map(([id, layout]) => {
        const widget = resolve(id);
        if (!widget || widget.locked) return null;
        const hover = pointer ? cellAt(layout, pointer) : null;
        const selected = selectedIds.includes(id);
        return kanbanAddCardRows(layout).map(({ rect, column, lane, empty }) => {
          const left = (rect.x - camera.x) * camera.zoom + viewport.width / 2;
          const top = (rect.y - camera.y) * camera.zoom + viewport.height / 2;
          if (rect.width <= 0 || left + rect.width * camera.zoom < 0 || left > viewport.width ||
              top + rect.height * camera.zoom < 0 || top > viewport.height) return null;
          const availableHeight = (lane.top + lane.height - rect.y) * camera.zoom;
          const scale = Math.min(1, Math.max(camera.zoom, Math.min(availableHeight, rect.width * camera.zoom) / 32));
          const cell = { kanbanId: id, columnId: column.id, swimlaneId: lane.id };
          const hovered = hover?.columnId === cell.columnId && hover.swimlaneId === cell.swimlaneId;
          const location = lane.title.trim()
            ? t("kanban.card.cellName", { column: column.title, lane: lane.title })
            : column.title;
          return (
            <Button
              key={`${id}|${column.id}|${lane.id}`}
              variant="ghost"
              size="compact"
              icon="plus"
              className="kanban-add-card"
              aria-label={t("kanban.card.addHere", { location })}
              data-visible={empty || hovered ? "" : undefined}
              data-selected={selected ? "" : undefined}
              style={{ left, top, maxWidth: rect.width * camera.zoom / scale, "--kanban-add-scale": scale } as CSSProperties}
              onClick={() => executePartCommand(board, "kanban.cell", "kanban.card.add",
                () => onAdd(cell.kanbanId, cell.columnId, cell.swimlaneId), "bar")}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu({ kind: "cell", ...cell }, { x: event.clientX, y: event.clientY, world: { x: rect.x, y: rect.y } });
              }}
            >
              {t("kanban.card.addShort")}
            </Button>
          );
        });
      })}
    </div>
  );
}
