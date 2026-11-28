import { recordPartTarget } from "./selection-ui/commandExecution";
import { useCallback, useState } from "react";
import type { MutableRefObject } from "react";
import type { BoardDocument } from "@remo/doc";
import type { KanbanState } from "@remo/model";
import { buildBoardMenu, type AxisDeleteConfirmation } from "./boardMenu";
import type { ContextTarget } from "./BoardCanvas";
import type { MenuState } from "./ContextMenu";
import type { TranslationKey } from "./i18n";

/**
 * The canvas context menu: where it opened, and what it shows there.
 *
 * Right-click and Shift+F10 both land here; the menu is one component with one state
 * (`ContextMenu`), and the items come from the board's command registry (`boardMenu.ts`).
 */
export function useBoardContextMenu({
  board,
  kanbanStates,
  commandContext,
  writeBlocked,
  copyIds,
  duplicateIds,
  pasteSelection,
  addCard,
  setSelectedIds,
  menuPoint,
  t,
  count,
  onNotice,
}: {
  board: BoardDocument;
  kanbanStates: Record<string, KanbanState>;
  commandContext: Parameters<typeof buildBoardMenu>[0]["commandContext"];
  writeBlocked: boolean;
  copyIds: (ids: string[]) => Promise<boolean>;
  duplicateIds: (ids: string[]) => void;
  pasteSelection: (point?: { x: number; y: number }) => Promise<void>;
  /** A new card in one kanban cell (ADR-324 §4). */
  addCard?: (kanbanId: string, columnId: string, swimlaneId: string) => void;
  setSelectedIds: (ids: string[]) => void;
  /** Where the last menu was opened, so a command that needs a point can use it. */
  menuPoint: MutableRefObject<{ x: number; y: number } | null>;
  t: (key: TranslationKey) => string;
  count: (key: "objects", n: number) => string;
  onNotice?: (text: string) => void;
}) {
  const [menu, setMenu] = useState<(MenuState & { column?: Extract<ContextTarget, {kind: "column"}> }) | null>(null);
  const [axisDelete, setAxisDelete] = useState<AxisDeleteConfirmation | null>(null);

  const openMenu = useCallback(
    (
      target: ContextTarget,
      point: { x: number; y: number; world: { x: number; y: number } },
      /** The button that opened the menu, if a button did (ADR-321): focus returns to it. */
      returnFocus?: HTMLElement,
    ) => {
      const result = buildBoardMenu({
        target,
        point,
        board,
        kanbanStates,
        commandContext,
        writeBlocked,
        copyIds,
        duplicateIds,
        pasteSelection,
        addCard,
        confirmAxisDelete: setAxisDelete,
        t,
        count,
        onNotice,
      });
      if (result.menu) {
        const scope = {
          column: "kanban.column", swimlane: "kanban.lane", card: "kanban.card",
          cell: "kanban.cell", kanban: "kanban.body",
        } as Partial<Record<ContextTarget["kind"], string>>;
        const part = scope[target.kind];
        if (part) recordPartTarget(board, part);
      }
      if (result.select) setSelectedIds(result.select);
      if (result.point) menuPoint.current = result.point;
      const opened = result.menu && returnFocus ? { ...result.menu, returnFocus } : result.menu;
      setMenu(opened && target.kind === "column" ? { ...opened, column: target } : opened);
    },
    [
      board,
      commandContext,
      copyIds,
      duplicateIds,
      kanbanStates,
      pasteSelection,
      addCard,
      setSelectedIds,
      t,
      count,
      writeBlocked,
      onNotice,
    ],
  );

  return { menu, openMenu, closeMenu: () => setMenu(null), axisDelete, cancelAxisDelete: () => setAxisDelete(null) };
}
