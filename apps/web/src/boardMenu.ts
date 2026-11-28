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
import { setSectionView } from "./sectionView";
import { openSectionLayout } from "./sectionLayoutStore";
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
import { paletteChoices, type CommandContext } from "./commands";
import { KANBAN_COMMANDS, type KanbanCommand } from "./commandsKanban";
import { menuContextFor, menuGroups } from "./selection-ui/menuRows";
import { AXIS_GROUPS, axisCommandsFor, type AxisGroup, type AxisTarget } from "./commandsAxis";
import type { TranslationKey } from "./i18n";

export interface BoardMenuResult {
  menu: MenuState | null;
  /** Objects the click selects; a card right-click is also a selection. */
  select: string[] | null;
  /** The click point, for a command that needs it (Info, paste). */
  point: { x: number; y: number } | null;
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

  if (target.kind === "column" || target.kind === "swimlane" || target.kind === "card") {
    const state = kanbanStates[target.kanbanId];
    if (!state) return result;
    const id = target.kanbanId;
    const canWrite = !writeBlocked && !board.readWidget(id)?.locked;
    type Binding = Pick<MenuItem, "action" | "grid" | "disabled" | "shortcut" | "stepper" | "pairedWithNext" | "visibleLabel">;
    const bindings: Record<string, Binding> = {};
    let title: string;
    if (target.kind === "column") {
      const index = state.columns.findIndex(col => col.id === target.columnId);
      const column = state.columns[index];
      if (!column) return result;
      title = t("menu.column", { title: column.title });
      bindings["axis.rename"] = {action: () => openKanbanTitleEdit({kanbanId: id, kind: "column", id: column.id})};
      bindings["kanban.column.color"] = paletteRow({
        title: "menu.columnColor", caption: "menu.columnColorCaption", levels: [300,600], current: column.accent ?? "",
        inline: { subscribe: board.subscribe, read: () => board.snapshot().kanbanStates[id]?.columns
          .find(col => col.id === column.id)?.accent?.toLowerCase() ?? "" },
        pick: color => setColumnAccent(board, id, column.id, color), t});
      bindings["kanban.column.wip"] = {stepper: {
        subscribe: board.subscribe,
        read: () => board.snapshot().kanbanStates[id]?.columns.find(col => col.id === column.id)?.wipLimit ?? 0,
        write: n => setColumnWip(board, id, column.id, n || null),
        lower: t("menu.wipLess"), higher: t("menu.wipMore"), empty: t("menu.wipNone"), hint: t("inspector.wipHint"),
      }};
      bindings["axis.insertBefore"] = {action: () => addColumn(board, id, t("menu.newColumn"), index)};
      bindings["axis.insertAfter"] = {action: () => addColumn(board, id, t("menu.newColumn"), index + 1)};
      bindings["axis.moveBack"] = {disabled: index === 0, action: () => moveColumn(board, id, column.id, index - 1)};
      bindings["axis.moveForward"] = {disabled: index === state.columns.length - 1, action: () => moveColumn(board, id, column.id, index + 1)};
      bindings["axis.delete"] = {disabled: state.columns.length <= 1, action: () => deleteColumn(board, id, column.id)};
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
      bindings["axis.delete"] = {disabled: state.swimlanes.length <= 1, action: () => deleteSwimlane(board, id, lane.id)};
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
        pick: color => setCardFill(board, card, color),
        reset: {label: t("menu.likeColumn"), active: !own, pick: () => setCardFill(board, card, null)}, t});
      bindings["kanban.card.color"].disabled = Boolean(widget?.locked);
      bindings["kanban.card.delete"] = {disabled: Boolean(widget?.locked), shortcut: "Del", action: () => deleteWidgets(board, [card])};
    }
    const rowsFor = (group: KanbanCommand["group"]): MenuItem[] => KANBAN_COMMANDS
      .filter(command => command.target === target.kind && command.group === group)
      .map(command => {
        const binding = bindings[command.id]!;
        return { ...binding, commandId: command.id, icon: command.icon, label: t(command.label),
          danger: group === "danger", disabled: binding.disabled || (!canWrite && command.id !== "kanban.card.copy") };
      });
    // A column or a lane is an axis: the same rows as a table axis, in the same order
    // (ADR-324 §1); a card keeps its own short list.
    const axisRows = (axis: AxisTarget, group: AxisGroup): MenuItem[] => axisCommandsFor(axis)
      .filter(command => command.group === group)
      .map(command => {
        const binding = bindings[command.id]!;
        return { ...binding, commandId: command.id, icon: command.icon, label: t(command.text),
          pairedWithNext: command.pairedWithNext, visibleLabel: command.visible && t(command.visible),
          danger: group === "danger", disabled: binding.disabled || !canWrite };
      });
    const axis: AxisTarget | null = target.kind === "column" ? "kanban.column" : target.kind === "swimlane" ? "kanban.lane" : null;
    const groups = axis
      ? AXIS_GROUPS.map(group => axisRows(axis, group))
      : [rowsFor("main"), rowsFor("edit"), rowsFor("danger")];
    menu({ x, y, title, groups: groups.filter(rows => rows.length) });
    return result;
  }

  if (target.kind === "kanban" || target.kind === "cell") {
    const kanbanId = target.kanbanId;
    const canWrite = !writeBlocked && !board.readWidget(kanbanId)?.locked;
    const row = (id: string, action: () => void, disabled = false): MenuItem => {
      const command = KANBAN_COMMANDS.find((entry) => entry.id === id)!;
      return { commandId: id, label: t(command.label), icon: command.icon, disabled: disabled || !canWrite, action };
    };
    const whole = [
      row("kanban.column.add", () => addColumn(board, kanbanId, t("menu.newColumn"))),
      row("kanban.lane.add", () => addSwimlane(board, kanbanId, t("menu.newSwimlane"))),
    ];
    if (target.kind === "kanban") {
      menu({ x, y, title: t("menu.kanban"), groups: [whole] });
      return result;
    }
    const state = kanbanStates[kanbanId];
    const column = state?.columns.find((entry) => entry.id === target.columnId);
    const lane = state?.swimlanes.find((entry) => entry.id === target.swimlaneId);
    if (!column || !lane) return result;
    menu({
      x,
      y,
      title: t("menu.cell", { column: column.title, lane: lane.title }),
      groups: [
        [row("kanban.card.add", () => addCard?.(kanbanId, column.id, lane.id), !addCard)],
        whole,
      ],
    });
    return result;
  }

  if (target.kind === "selection" && target.ids.length) {
    // The menu is the command list: same rows, same enablement, same run as the keyboard
    // and the panel (ADR-050). Info needs the click point, which is what `menuPoint` is for.
    result.point = { x, y };
    const context: CommandContext = { ...commandContext, ids: target.ids };
    const frame = target.ids.length === 1 ? board.readWidget(target.ids[0]!) : undefined;
    const table =
      frame?.type === "frame" && frame.layout?.kind === "table" && frame.layout.active !== false;
    const readOnly = (commandId: string) =>
      commandId === "copy" ||
      commandId === "copyLink" ||
      commandId === "copyStyle" ||
      commandId === "info" ||
      // A reader sees an object's details in the properties panel too (ADR-321).
      commandId === "properties";

    const sectionItems: MenuItem[] = [];
    if (frame?.type === "frame" && !writeBlocked) {
      const locked = Boolean(frame.locked);
      const reason = locked ? ` — ${t("section.view.locked")}` : "";
      const isCover = board.meta.get("coverFrameId") === frame.id;
      sectionItems.push({
        label: t(isCover ? "home.useBoardCover" : "home.makeCover"),
        icon: "image",
        action: () => board.transact(() => {
          if (isCover) board.meta.delete("coverFrameId");
          else board.meta.set("coverFrameId", frame.id);
        }),
      });
      sectionItems.push(
        {
          label: `${t("section.view.toTable")}${reason}`,
          icon: "table",
          action: () => {
            if (locked) return;
            const objects = board.readWidgets().filter((widget) => widget.parentId === frame.id);
            if (!frame.layout && objects.length) openSectionLayout(frame.id);
            else setSectionView(board, frame.id, "table", t);
          },
          disabled: locked || Boolean(table),
        },
        {
          label: `${t("section.view.toFree")}${reason}`,
          icon: "frame",
          action: () => {
            if (locked) return;
            setSectionView(board, frame.id, "free", t);
            if (table) onNotice?.(t("section.view.removed"));
          },
          disabled: locked || !table,
        },
      );
    }
    // The rows, their groups and submenus come from `menus.json` (ADR-322 §5). A frame's
    // own rows (cover, table view) are not registry commands yet, so they arrive as one
    // «Раздел ›» submenu at the head of the first group of rows (T322 C4 moves them).
    const widgets = target.ids
      .map((id) => board.readWidget(id))
      .filter((widget): widget is NonNullable<typeof widget> => Boolean(widget));
    const groups = menuGroups(menuContextFor(widgets), {
      context,
      t,
      readOnly: writeBlocked ? readOnly : undefined,
    });
    if (sectionItems.length) {
      const section: MenuItem = {
        label: t("menu.group.section"),
        icon: "frame",
        submenu: { groups: [sectionItems] },
      };
      const first = groups.find((group) => !group[0]?.iconRow);
      if (first) first.unshift(section);
      else groups.push([section]);
    }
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
