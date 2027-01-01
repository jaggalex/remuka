import { layoutsFor, paintedOverlap } from "@remo/canvas";
import { nudgeable, nudgeWidgets, planLayers, reorderWidgets, type LayerMove } from "@remo/doc";
import { kindOf, type Widget } from "@remo/model";
import { selectedWidgets } from "./commandRefusal";
import type { Command, CommandContext, MenuSubject } from "./commands";
import type { TranslationKey } from "./i18n";

/** The order of the layers and «Nudge» (ADR-039, ADR-378). */

const layered = (widgets: readonly Widget[]) => widgets.some((widget) => kindOf(widget.type).layered);

/** A card stands where its kanban puts it, so cards alone have no layer commands at all. */
const hasLayers = (subject: MenuSubject) => subject.kind === "objects" && layered(subject.widgets);
const offered = (ctx: CommandContext) => !ctx.ids.length || layered(selectedWidgets(ctx));

const overlapOf = (ctx: CommandContext, widgets: readonly Widget[]) =>
  paintedOverlap(widgets, layoutsFor(widgets, ctx.board.snapshot().kanbanStates));

/** One context is asked by several surfaces and rows on every repaint of the panel. */
const answers = new WeakMap<CommandContext, Partial<Record<LayerMove, boolean>>>();

function canStep(ctx: CommandContext, move: "forward" | "backward"): boolean {
  const known = answers.get(ctx) ?? {};
  answers.set(ctx, known);
  known[move] ??= layered(selectedWidgets(ctx)) && planLayers(ctx.widgets, ctx.ids, move, overlapOf(ctx, ctx.widgets)) !== null;
  return known[move];
}

function reorder(ctx: CommandContext, move: LayerMove): void {
  // The room may have changed since the menu opened, so the order is planned on it as it is.
  reorderWidgets(ctx.board, ctx.ids, move, overlapOf(ctx, ctx.board.snapshot().widgets));
}

/** Nothing here for cards alone; a step also needs an object to pass. */
const refusal = (nothing: TranslationKey) => (ctx: CommandContext): TranslationKey =>
  !ctx.ids.length ? "search.needSelection" : offered(ctx) ? nothing : "layers.card";

const shared = {
  applies: hasLayers,
  visible: offered,
  group: "arrange",
  surfaces: ["menu", "panel", "palette"],
} satisfies Partial<Command>;

export const LAYER_COMMANDS: readonly Command[] = [
  {
    ...shared,
    id: "front",
    label: () => "menu.front",
    synonyms: { ru: ["наверх", "передний план", "слой"], en: ["front", "bring to front", "layer"] },
    icon: "layer-top",
    shortcut: { key: "]", code: "BracketRight", mod: true, shift: true },
    enabled: (ctx) => layered(selectedWidgets(ctx)),
    unavailable: refusal("search.needSelection"),
    run: (ctx) => reorder(ctx, "front"),
  },
  {
    ...shared,
    id: "forward",
    label: () => "menu.forward",
    synonyms: { ru: ["выше", "слой", "вперёд"], en: ["forward", "raise", "layer"] },
    icon: "layer-up",
    shortcut: { key: "]", code: "BracketRight", mod: true },
    enabled: (ctx) => canStep(ctx, "forward"),
    unavailable: refusal("layers.top"),
    run: (ctx) => reorder(ctx, "forward"),
  },
  {
    ...shared,
    id: "backward",
    label: () => "menu.backward",
    synonyms: { ru: ["ниже", "слой", "назад"], en: ["backward", "lower", "layer"] },
    icon: "layer-down",
    shortcut: { key: "[", code: "BracketLeft", mod: true },
    enabled: (ctx) => canStep(ctx, "backward"),
    unavailable: refusal("layers.bottom"),
    run: (ctx) => reorder(ctx, "backward"),
  },
  {
    ...shared,
    id: "back",
    label: () => "menu.back",
    synonyms: { ru: ["вниз", "задний план", "слой"], en: ["back", "send to back", "layer"] },
    icon: "layer-bottom",
    shortcut: { key: "[", code: "BracketLeft", mod: true, shift: true },
    enabled: (ctx) => layered(selectedWidgets(ctx)),
    unavailable: refusal("search.needSelection"),
    run: (ctx) => reorder(ctx, "back"),
  },
];

const LAYER_IDS: ReadonlySet<string> = new Set(LAYER_COMMANDS.map((command) => command.id));

export const isLayerCommand = (id: string): boolean => LAYER_IDS.has(id);

export const NUDGE_COMMAND: Command = {
  id: "nudge",
  label: () => "inspector.nudge",
  group: "arrange",
  synonyms: { ru: ["сдвинуть", "вправо"], en: ["nudge", "right"] },
  surfaces: ["panel"],
  enabled: (ctx) => nudgeable(ctx.widgets, ctx.ids).length > 0,
  unavailable: (ctx) => {
    const selected = selectedWidgets(ctx);
    if (!selected.length) return "search.needSelection";
    return selected.some((widget) => widget.type === "connector") ? "nudge.line" : "nudge.card";
  },
  run: (ctx) => nudgeWidgets(ctx.board, ctx.ids),
};
