import { recordPartTarget } from "./selection-ui/commandExecution";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { BoardDocument } from "@remo/doc";
import type { KanbanState } from "@remo/model";
import { buildBoardMenu, type AxisDeleteConfirmation } from "./boardMenu";
import type { ContextTarget } from "./BoardCanvas";
import type { MenuState } from "./ContextMenu";
import type { TranslationKey } from "./i18n";
import { liveIds } from "./liveSelection";

interface MenuSubject {
  target: ContextTarget;
  point: { x: number; y: number; world: { x: number; y: number } };
  returnFocus?: HTMLElement;
}

/** The part of a kanban the menu was opened on is still in the room. */
function stillThere(
  target: Exclude<ContextTarget, { kind: "selection" }>,
  kanbanStates: Record<string, KanbanState>,
): boolean {
  const state = kanbanStates[target.kanbanId];
  if (!state) return false;
  const column = target.kind === "swimlane" || state.columns.some((entry) => entry.id === target.columnId);
  const lane = target.kind === "column" || state.swimlanes.some((entry) => entry.id === target.swimlaneId);
  return column && lane;
}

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
  /** What the open menu is about: another person may remove that, or some of it (ADR-364 §6). */
  const [subject, setSubject] = useState<MenuSubject | null>(null);
  const [axisDelete, setAxisDelete] = useState<AxisDeleteConfirmation | null>(null);

  const reopen = useRef<typeof openMenu>(undefined);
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
        // The row closes its menu when it has run; the next one opens after that.
        openWhole: (kanbanId) => void window.setTimeout(
          () => reopen.current?.({ kind: "selection", ids: [kanbanId] }, point, returnFocus)),
        confirmAxisDelete: setAxisDelete,
        t,
        count,
        onNotice,
      });
      if (result.menu) {
        const scope = {
          column: "kanban.column", swimlane: "kanban.lane", cell: "kanban.cell",
        } as Partial<Record<ContextTarget["kind"], string>>;
        const part = scope[target.kind];
        if (part) recordPartTarget(board, part);
      }
      if (result.select) setSelectedIds(result.select);
      if (result.point) menuPoint.current = result.point;
      const opened = result.menu && returnFocus ? { ...result.menu, returnFocus } : result.menu;
      setSubject({ target, point, returnFocus });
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

  reopen.current = openMenu;

  const { widgets } = commandContext;
  useEffect(() => {
    if (!menu || !subject) return;
    const { target, point, returnFocus } = subject;
    if (target.kind !== "selection") {
      if (!stillThere(target, kanbanStates)) setMenu(null);
      return;
    }
    const ids = liveIds(target.ids, widgets);
    if (ids === target.ids) return;
    setMenu(null);
    // The rows, the title and the commands are about the objects that are left.
    if (ids.length) window.setTimeout(() => reopen.current?.({ kind: "selection", ids }, point, returnFocus));
  }, [menu, subject, widgets, kanbanStates]);

  return { menu, openMenu, closeMenu: () => setMenu(null), axisDelete, cancelAxisDelete: () => setAxisDelete(null) };
}
