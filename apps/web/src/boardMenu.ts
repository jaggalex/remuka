import { executePartCommand } from "./selection-ui/commandExecution";
import {
  addColumn,
  setColumnAccent,
  setColumnWip,
  addSwimlane,
  deleteColumn,
  deleteSwimlane,
  deleteWidgets,
  moveColumn,
  moveSwimlane,
  setCardFill,
  type BoardDocument,
} from "@remo/doc";
import { openKanbanTitleEdit } from "./kanbanTitleEditStore";
import {
  FILL_LEVELS,
  cardFillFor,
  type ColorLevel,
  type KanbanState,
  type Widget,
  type WidgetType,
} from "@remo/model";
import type { ContextTarget } from "./BoardCanvas";
import type { MenuGrid, MenuItem, MenuState } from "./ContextMenu";
import { commandById, commandRefusal, paletteChoices, type CommandContext } from "./commands";
import { lockLine } from "./commandRefusal";
import { KANBAN_COMMANDS } from "./commandsKanban";
import { menuContextFor, menuGroups } from "./selection-ui/menuRows";
import { partGroups } from "./selection-ui/menus";
import { AXIS_COMMANDS, type AxisTarget } from "./commandsAxis";
import type { TranslationKey } from "./i18n";

export interface BoardMenuResult {
  menu: MenuState | null;
  /** Objects the click selects; a card right-click is also a selection. */
  select: string[] | null;
  /** The click point, for a command that needs it (Info, paste). */
  point: { x: number; y: number } | null;
}

export interface AxisDeleteConfirmation {
  title: string;
  description: string;
  label: string;
  confirm: () => void;
}

/**
 * The one-word name of what was right-clicked, for the menu's title (ADR-267 §3).
 *
 * The title names the target, not the command, which is why it lives here and not in
 * the registry: the same commands appear over a note, a shape and a multi-selection.
 */
const OBJECT_TITLE: Partial<Record<WidgetType, TranslationKey>> = {
  sticky_note: "tool.sticky",
  shape: "tool.shape",
  text: "tool.text",
  connector: "tool.connector",
  frame: "tool.frame",
  image: "tool.image",
  timer: "ds.timer",
  kanban: "canvas.kanban",
  card: "menu.card",
  group: "canvas.group",
};

/** What the menu calls its target, e.g. "Sticky note" or "Table". */
function objectTitle(widget: Widget): TranslationKey {
  const table =
    widget.type === "frame" && widget.layout?.kind === "table" && widget.layout.active !== false;
  if (table) return "section.view.table";
  return OBJECT_TITLE[widget.type] ?? "menu.object";
}

/** A row that opens a colour grid, built from the palette's own words (ADR-127). */
function paletteRow({
  title,
  caption,
  levels,
  current,
  pick,
  reset,
  inline,
  t,
}: {
  title: TranslationKey;
  caption?: TranslationKey;
  levels: readonly ColorLevel[];
  current: string;
  pick: (value: string) => void;
  reset?: MenuGrid["reset"];
  inline?: MenuGrid["inline"];
  t: (key: TranslationKey) => string;
}): MenuItem {
  return {
    label: t(title),
    icon: "palette",
    grid: {
      title: t(title),
      caption: caption && t(caption),
      // Seven columns per row, in the model's order: the same grid the colour window
      // and the column menu draw, only reached from a row (ADR-267 §3).
      choices: paletteChoices(levels).map((choice) => ({
        value: choice.value,
        label: t(choice.label),
      })),
      current: current.toLowerCase(),
      pick,
      inline,
      reset,
    },
  };
}

/**
 * The canvas context menu for whatever was right-clicked.
 *
 * A pure builder: it decides which items exist, in what order and whether they are
 * enabled, and hands the answer back to App. The menu therefore cannot mutate the
 * document on its own, and the selection menu is the command list itself — same rows,
 * same enablement, same run as the keyboard and the panel (ADR-050). Rows are grouped
 * by the command's own `group`, so the order main → clipboard → arrange → danger is a
 * property of the registry rather than a list kept beside it (ADR-267 §3).
 */
export function buildBoardMenu({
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
  confirmAxisDelete,
  count,
  t,
  onNotice,
}: {
  target: ContextTarget;
  point: { x: number; y: number; world: { x: number; y: number } };
  board: BoardDocument;
  kanbanStates: Record<string, KanbanState>;
  commandContext: CommandContext;
  writeBlocked: boolean;
  copyIds: (ids: string[]) => Promise<boolean>;
  duplicateIds: (ids: string[]) => void;
  pasteSelection: (at?: { x: number; y: number }) => Promise<void>;
  /** A new card in one cell, selected and in its editor (ADR-324 §4); the app owns both. */
  addCard?: (kanbanId: string, columnId: string, swimlaneId: string) => void;
  confirmAxisDelete?: (request: AxisDeleteConfirmation) => void;
  /** Russian's three counted forms: "1 объект / 3 объекта" (ADR-265 §2). */
  count?: (key: "objects", n: number) => string;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  onNotice?: (text: string) => void;
}): BoardMenuResult {
  const result: BoardMenuResult = { menu: null, select: null, point: null };
  /** Every branch below sets the menu; the helper keeps that a single assignment. */
  const menu = (state: MenuState | null) => {
    result.menu = state;
  };
  const { x, y } = point;
  /** Why a kanban's part is off: the first locked one of these, the kanban before its card. */
  const partNote = (ids: string[]): string | undefined => {
    const locked = ids.map((id) => board.readWidget(id)).find((widget) => widget?.locked);
    return locked && !writeBlocked ? (lockLine([locked], commandContext, t) ?? undefined) : undefined;
  };

  if (target.kind === "column" || target.kind === "swimlane" || target.kind === "card") {
    const state = kanbanStates[target.kanbanId];
    if (!state) return result;
    const id = target.kanbanId;
    const canWrite = !writeBlocked && !board.readWidget(id)?.locked;
    const note = partNote([id, ...(target.kind === "card" ? [target.cardId] : [])]);
    type Binding = Pick<MenuItem, "action" | "grid" | "disabled" | "shortcut" | "submenu" | "visibleLabel">;
    const bindings: Record<string, Binding> = {};
    let requiresDeleteConfirmation = false;
    let title: string;
    const bindDelete = (
      kind: "column" | "lane", axis: { id: string; title: string }, axisCount: number, remove: () => void,
    ) => {
      const field = kind === "column" ? "columnId" : "swimlaneId";
      requiresDeleteConfirmation = Object.values(state.cards).some((card) => card[field] === axis.id);
      bindings["axis.delete"] = {
        disabled: axisCount <= 1,
        action: () => {
          const cards = board.snapshot().kanbanStates[id]?.cards ?? {};
          if (!Object.values(cards).some((card) => card[field] === axis.id)) {
            remove();
            return;
          }
          confirmAxisDelete?.({
            title: t(kind === "column" ? "section.axis.deleteTitle" : "menu.deleteSwimlaneTitle", { name: axis.title }),
            description: t(kind === "column" ? "menu.moveCardsToColumn" : "menu.moveCardsToSwimlane"),
            label: t(kind === "column" ? "section.axis.deleteColumn" : "menu.deleteSwimlane"),
            confirm: remove,
          });
        },
      };
    };
    if (target.kind === "column") {
      const index = state.columns.findIndex(col => col.id === target.columnId);
      const column = state.columns[index];
      if (!column) return result;
      title = t("menu.column", { title: column.title });
      bindings["axis.rename"] = {action: () => openKanbanTitleEdit({kanbanId: id, kind: "column", id: column.id})};
      const colour = paletteRow({
        title: "menu.columnColor", caption: "menu.columnColorCaption", levels: [300,600], current: column.accent ?? "",
        inline: { subscribe: board.subscribe, read: () => board.snapshot().kanbanStates[id]?.columns
          .find(col => col.id === column.id)?.accent?.toLowerCase() ?? "" },
        pick: color => executePartCommand(board, "kanban.column", "kanban.column.color", () => setColumnAccent(board, id, column.id, color)), t});
      bindings["kanban.column.color"] = {
        visibleLabel: t("menu.colour"),
        submenu: { groups: [[colour]] },
      };
      const wipLabel = t("menu.columnWip");
      const limit: MenuItem = { label: wipLabel, stepper: {
        subscribe: board.subscribe,
        read: () => board.snapshot().kanbanStates[id]?.columns.find(col => col.id === column.id)?.wipLimit ?? 0,
        write: n => executePartCommand(board, "kanban.column", "kanban.column.wip", () => setColumnWip(board, id, column.id, n || null)),
        lower: t("menu.wipLess"), higher: t("menu.wipMore"), empty: t("menu.wipNone"), hint: t("inspector.wipHint"),
      }};
      bindings["kanban.column.wip"] = {
        visibleLabel: column.wipLimit ? `${wipLabel} · ${column.wipLimit}` : undefined,
        submenu: { groups: [[limit]] },
      };
      bindings["axis.insertBefore"] = {action: () => addColumn(board, id, t("menu.newColumn"), index)};
      bindings["axis.insertAfter"] = {action: () => addColumn(board, id, t("menu.newColumn"), index + 1)};
      bindings["axis.moveBack"] = {disabled: index === 0, action: () => moveColumn(board, id, column.id, index - 1)};
      bindings["axis.moveForward"] = {disabled: index === state.columns.length - 1, action: () => moveColumn(board, id, column.id, index + 1)};
      bindDelete("column", column, state.columns.length, () => deleteColumn(board, id, column.id));
    } else if (target.kind === "swimlane") {
      const index = state.swimlanes.findIndex(lane => lane.id === target.swimlaneId);
      const lane = state.swimlanes[index];
      if (!lane) return result;
      title = t("menu.swimlane", { title: lane.title });
      bindings["axis.rename"] = {action: () => openKanbanTitleEdit({kanbanId: id, kind: "lane", id: lane.id})};
      bindings["axis.insertBefore"] = {action: () => addSwimlane(board, id, t("menu.newSwimlane"), index)};
      bindings["axis.insertAfter"] = {action: () => addSwimlane(board, id, t("menu.newSwimlane"), index + 1)};
      bindings["axis.moveBack"] = {disabled: index === 0, action: () => moveSwimlane(board, id, lane.id, index - 1)};
      bindings["axis.moveForward"] = {disabled: index === state.swimlanes.length - 1, action: () => moveSwimlane(board, id, lane.id, index + 1)};
      bindDelete("lane", lane, state.swimlanes.length, () => deleteSwimlane(board, id, lane.id));
    } else {
      title = t("menu.card");
      const card = target.cardId;
      result.select = [card];
      result.point = { x, y };
      const accent = state.columns.find(column => column.id === state.cards[card]?.columnId)?.accent;
      const widget = board.readWidget(card);
      const own = widget?.style?.fillColor;
      bindings["kanban.card.copy"] = {shortcut: "⌘C", action: () => void copyIds([card])};
      bindings["kanban.card.duplicate"] = {shortcut: "⌘D", action: () => duplicateIds([card])};
      bindings["kanban.card.color"] = paletteRow({title: "menu.cardColour", levels: FILL_LEVELS, current: own ?? cardFillFor(accent),
        pick: color => executePartCommand(board, "kanban.card", "kanban.card.color", () => setCardFill(board, card, color)),
        reset: {label: t("menu.likeColumn"), active: !own, pick: () => executePartCommand(board, "kanban.card", "kanban.card.color", () => setCardFill(board, card, null))}, t});
      bindings["kanban.card.color"].disabled = Boolean(widget?.locked);
      bindings["kanban.card.delete"] = {disabled: Boolean(widget?.locked), shortcut: "Del", action: () => deleteWidgets(board, [card])};
    }
    // The rows and their order come from `menus.json` (T322 C4); a column or a lane reads
    // like a table axis (ADR-324 §1), a card keeps its own short list.
    const part = target.kind === "column" ? "kanban.column" : target.kind === "swimlane" ? "kanban.lane" : "kanban.card";
    const describe = (commandId: string) => {
      const axis = AXIS_COMMANDS.find(command => command.id === commandId);
      if (axis) {
        const words = part === "kanban.card" ? undefined : axis.label[part as AxisTarget];
        const visible = part === "kanban.card" ? undefined : axis.visibleLabel?.[part as AxisTarget];
        return words ? { label: words, icon: axis.icon, danger: axis.group === "danger", visible } : null;
      }
      const card = KANBAN_COMMANDS.find(command => command.id === commandId);
      return card ? { label: card.label, icon: card.icon, danger: card.group === "danger", visible: undefined } : null;
    };
    const rowFor = (commandId: string): MenuItem | null => {
      const binding = bindings[commandId];
      const words = describe(commandId);
      if (!binding || !words) return null;
      return { ...binding, commandId, icon: words.icon,
        action: binding.action ? () => executePartCommand(board, part, commandId, binding.action!) : undefined,
        label: t(words.label) + (commandId === "axis.delete" && requiresDeleteConfirmation ? "…" : ""),
        visibleLabel: words.visible ? t(words.visible) : binding.visibleLabel, danger: words.danger,
        disabled: binding.disabled || (!canWrite && commandId !== "kanban.card.copy") };
    };
    const groups = partGroups(part).map(group => group.flatMap((entry): MenuItem[] => {
      if (typeof entry === "string") {
        const row = rowFor(entry);
        return row ? [row] : [];
      }
      const [first, second] = entry.map(rowFor);
      return first && second ? [{ ...first, pairedWithNext: true }, second] : [first, second].filter((row): row is MenuItem => row !== null);
    }));
    menu({ x, y, title, note, groups: groups.filter(rows => rows.length) });
    return result;
  }

  if (target.kind === "kanban" || target.kind === "cell") {
    const kanbanId = target.kanbanId;
    const canWrite = !writeBlocked && !board.readWidget(kanbanId)?.locked;
    const state = kanbanStates[kanbanId];
    const column = target.kind === "cell" ? state?.columns.find((entry) => entry.id === target.columnId) : undefined;
    const lane = target.kind === "cell" ? state?.swimlanes.find((entry) => entry.id === target.swimlaneId) : undefined;
    if (target.kind === "cell" && (!column || !lane)) return result;
    const actions: Record<string, { action: () => void; disabled?: boolean }> = {
      "kanban.column.add": { action: () => addColumn(board, kanbanId, t("menu.newColumn")) },
      "kanban.lane.add": { action: () => addSwimlane(board, kanbanId, t("menu.newSwimlane")) },
      "kanban.card.add": { action: () => column && lane && addCard?.(kanbanId, column.id, lane.id), disabled: !addCard },
    };
    // Rows and order from `menus.json` (T322 C4): a cell offers a card, then the whole kanban's rows.
    const part = target.kind === "cell" ? "kanban.cell" : "kanban.body";
    const groups = partGroups(part).map((group) =>
      group.flatMap((entry): MenuItem[] => {
        const id = typeof entry === "string" ? entry : entry[0];
        const command = KANBAN_COMMANDS.find((candidate) => candidate.id === id);
        const bound = actions[id];
        if (!command || !bound) return [];
        return [{ commandId: id, label: t(command.label), icon: command.icon, disabled: Boolean(bound.disabled) || !canWrite, action: () => executePartCommand(board, part, id, bound.action) }];
      }),
    );
    menu({
      x,
      y,
      title: target.kind === "cell" && column && lane ? t("menu.cell", { column: column.title, lane: lane.title }) : t("menu.kanban"),
      note: partNote([kanbanId]),
      groups: groups.filter((rows) => rows.length),
    });
    return result;
  }

  if (target.kind === "selection" && target.ids.length) {
    // The menu is the command list: same rows, same enablement, same run as the keyboard
    // and the panel (ADR-050). Info needs the click point, which is what `menuPoint` is for.
    result.point = { x, y };
    if (!target.ids.every(id => commandContext.ids.includes(id)) || target.ids.length !== commandContext.ids.length) {
      result.select = [...target.ids];
    }
    const context: CommandContext = { ...commandContext, ids: target.ids };
    const frame = target.ids.length === 1 ? board.readWidget(target.ids[0]!) : undefined;
    // A reader keeps the rows that only read (ADR-093, ADR-321): the registry says which.
    const reads = (commandId: string) => {
      const command = commandById(commandId);
      return command?.needs === "read" && commandRefusal(command, context) === null;
    };

    // The rows, their groups and submenus come from `menus.json` (ADR-322 §5); a frame's
    // own rows (cover, table view) are registry commands in its «Раздел ›» (T322 C4).
    const widgets = target.ids
      .map((id) => board.readWidget(id))
      .filter((widget): widget is NonNullable<typeof widget> => Boolean(widget));
    const groups = menuGroups(menuContextFor(widgets), {
      context,
      t,
      readOnly: writeBlocked ? reads : undefined,
    });
    menu({
      x,
      y,
      title:
        target.ids.length === 1
          ? frame
            ? t(objectTitle(frame))
            : t("menu.object")
          : count
            ? count("objects", target.ids.length)
            : t("menu.objects", { count: target.ids.length }),
      note: writeBlocked ? undefined : (lockLine(widgets, commandContext, t) ?? undefined),
      groups,
    });
    return result;
  }

  // Empty canvas: the menu is about the board itself, and paste lands where the
  // click was rather than wherever the cascade happens to be (`menus.json` "canvas").
  menu({
    x,
    y,
    title: t("menu.canvas"),
    groups: menuGroups("canvas", {
      context: { ...commandContext, ids: [] },
      t,
      readOnly: writeBlocked ? (id) => id === "search.open" : undefined,
      override: { paste: { disabled: false, action: () => void pasteSelection(point.world) } },
    }),
  });

  return result;
}
