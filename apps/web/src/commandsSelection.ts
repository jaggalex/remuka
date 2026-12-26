import { addColumn, addSwimlane, setCardFill } from "@remo/doc";
import { cardFillFor, FILL_LEVELS, hasBackSide, type Widget } from "@remo/model";
import { paletteChoices, type Command, type CommandContext, type MenuSubject } from "./commands";
import { KANBAN_COMMANDS } from "./commandsKanban";
import { startMultiSelect } from "./multiSelect";
import { togglePeek } from "./peekStore";

/** Object commands that came with one menu for every way in (ADR-364). */

const sole = (type: Widget["type"]) => (subject: MenuSubject) =>
  subject.kind === "objects" && subject.widgets.length === 1 && subject.widgets[0]!.type === type;

const soleOf = (ctx: CommandContext, type: Widget["type"]): Widget | undefined => {
  const widget = ctx.ids.length === 1 ? ctx.widgets.find((entry) => entry.id === ctx.ids[0]) : undefined;
  return widget?.type === type ? widget : undefined;
};

const twoSided = (ctx: CommandContext): boolean => {
  const note = soleOf(ctx, "sticky_note");
  return Boolean(note && hasBackSide(note));
};

/** The main pointer is a finger: Shift and Space are not at hand. */
const underFinger = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches);

/** The whole kanban's own rows, the same two a cell offers (ADR-324 §4). */
const WHOLE_KANBAN: Record<string, (ctx: CommandContext, id: string) => void> = {
  "kanban.column.add": (ctx, id) => addColumn(ctx.board, id, ctx.t?.("menu.newColumn") ?? ""),
  "kanban.lane.add": (ctx, id) => addSwimlane(ctx.board, id, ctx.t?.("menu.newSwimlane") ?? ""),
};

export const SELECTION_COMMANDS: readonly Command[] = [
  {
    id: "sticky.peek",
    // Looking at the other side writes nothing (ADR-325).
    needs: "read",
    applies: sole("sticky_note"),
    visible: twoSided,
    label: () => "sticky.peek",
    group: "main",
    icon: "eye",
    shortcut: { key: " " },
    surfaces: ["menu"],
    synonyms: { ru: ["посмотреть оборот", "подсмотреть ответ"], en: ["see the back", "peek"] },
    enabled: twoSided,
    run: (ctx) => void togglePeek(ctx.widgets, ctx.ids),
  },
  {
    id: "select.many",
    visible: underFinger,
    label: () => "select.many",
    group: "main",
    icon: "status-done",
    surfaces: ["menu"],
    synonyms: { ru: ["выделить несколько"], en: ["multi-select"] },
    enabled: (ctx) => ctx.ids.length > 0,
    run: startMultiSelect,
  },
  {
    id: "kanban.card.color",
    needs: "unlocked",
    kind: "value",
    applies: sole("card"),
    label: () => "menu.cardColour",
    group: "main",
    icon: "palette",
    surfaces: ["menu"],
    synonyms: { ru: ["цвет карточки"], en: ["card colour", "card color"] },
    enabled: (ctx) => Boolean(soleOf(ctx, "card")),
    grid: (ctx) => {
      const card = soleOf(ctx, "card");
      if (!card) return null;
      const state = card.parentId ? ctx.board.snapshot().kanbanStates[card.parentId] : undefined;
      const accent = state?.columns.find((column) => column.id === state.cards[card.id]?.columnId)?.accent;
      const own = card.style?.fillColor;
      return {
        title: "menu.cardColour",
        choices: paletteChoices(FILL_LEVELS),
        current: (own ?? cardFillFor(accent)).toLowerCase(),
        pick: (value) => setCardFill(ctx.board, card.id, value),
        reset: { label: "menu.likeColumn", active: !own, pick: () => setCardFill(ctx.board, card.id, null) },
      };
    },
  },
  ...KANBAN_COMMANDS.flatMap((entry): Command[] => {
    const run = WHOLE_KANBAN[entry.id];
    if (!run) return [];
    return [{
      id: entry.id,
      needs: "unlocked",
      applies: sole("kanban"),
      label: () => entry.label,
      group: "main",
      icon: entry.icon,
      surfaces: ["menu"],
      synonyms: { ru: ["добавить в канбан"], en: ["add to the kanban"] },
      enabled: (ctx) => Boolean(soleOf(ctx, "kanban")),
      run: (ctx) => run(ctx, ctx.ids[0]!),
    }];
  }),
];
