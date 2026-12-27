import { setNoteFontSize, setNoteTextAlign, setTextColor } from "@remo/doc";
import type { Widget } from "@remo/model";
import { paletteChoices, type Command, type CommandContext, type CommandGridChoice } from "./commands";
import { currentInk, namedColorWord, TEXT_INKS } from "./object-panel/colorWindowData";

function supportsTextStyle(widget: Widget): boolean {
  return widget.type === "sticky_note" || widget.type === "shape" || widget.type === "text";
}

function textSelection(ctx: CommandContext): Widget[] {
  const selected = ctx.widgets.filter((widget) => ctx.ids.includes(widget.id));
  return selected.every(supportsTextStyle) ? selected : [];
}

function currentValue(widgets: readonly Widget[], read: (widget: Widget) => string): string {
  const values = new Set(widgets.map(read));
  return values.size === 1 ? (values.values().next().value ?? "") : "";
}

const SIZE_PRESETS = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64, 72, 96];
const ALIGNMENTS = ["left", "center", "right"] as const;
const INKS: readonly CommandGridChoice[] = [
  { value: "auto", label: "sticky.inkAuto" },
  { value: TEXT_INKS.dark, label: "color.inkDark" },
  { value: TEXT_INKS.black, label: namedColorWord("black", "text") },
  { value: TEXT_INKS.white, label: "color.inkWhite" },
];

const textValueCommand = {
  group: "main",
  kind: "value",
  needs: "unlocked",
  applies: (subject) =>
    subject.kind === "objects" && subject.widgets.length > 0 && subject.widgets.every(supportsTextStyle),
  surfaces: ["menu", "palette"],
  enabled: (ctx) => textSelection(ctx).some((widget) => !widget.locked),
} satisfies Pick<Command, "group" | "kind" | "applies" | "needs" | "surfaces" | "enabled">;

/** Object-wide text formatting. Inline marks and links belong to the active editor. */
export const TEXT_STYLE_COMMANDS: readonly Command[] = [
  {
    ...textValueCommand,
    id: "text.size",
    label: () => "sticky.textSize",
    icon: "text-size",
    synonyms: { ru: ["размер текста", "шрифт", "кегль"], en: ["text size", "font size"] },
    grid: (ctx) => {
      const widgets = textSelection(ctx);
      if (!widgets.length) return null;
      const current = currentValue(widgets, (widget) => String(widget.style?.fontSize ?? "auto"));
      const explicitSizes = widgets.map((widget) => widget.style?.fontSize).filter((size) => size != null);
      const sizes = [...new Set([...SIZE_PRESETS, ...explicitSizes])].sort((a, b) => a - b);
      return {
        title: "sticky.textSize",
        layout: "list",
        choices: [
          { value: "auto", label: "sticky.auto" },
          ...sizes.map((size) => ({ value: String(size), label: "text.sizeValue" as const, vars: { size } })),
        ],
        current,
        pick: (value) => {
          if (value === "auto" || sizes.includes(Number(value))) {
            setNoteFontSize(ctx.board, [...ctx.ids], value === "auto" ? null : Number(value));
          }
        },
      };
    },
  },
  {
    ...textValueCommand,
    id: "text.align",
    label: () => "sticky.alignment",
    icon: "align-center",
    synonyms: { ru: ["выравнивание текста"], en: ["text alignment", "align text"] },
    grid: (ctx) => {
      const widgets = textSelection(ctx);
      if (!widgets.length) return null;
      return {
        title: "sticky.alignment",
        layout: "list",
        choices: ALIGNMENTS.map((value) => ({ value, label: `sticky.align.${value}` as const })),
        current: currentValue(widgets, (widget) => widget.style?.textAlign ?? "center"),
        pick: (value) => {
          const align = ALIGNMENTS.find((entry) => entry === value);
          if (align) setNoteTextAlign(ctx.board, [...ctx.ids], align);
        },
      };
    },
  },
  {
    ...textValueCommand,
    id: "text.colour",
    label: () => "properties.textColour",
    icon: "palette",
    synonyms: { ru: ["цвет текста", "цвет шрифта"], en: ["text colour", "text color", "font color"] },
    grid: (ctx) => {
      const widgets = textSelection(ctx);
      if (!widgets.length) return null;
      const inks = widgets.map((widget) =>
        currentInk(widget.type === "text" ? widget.style?.color : widget.style?.textColor) ?? "auto",
      );
      const palette = [...INKS, ...paletteChoices([600])];
      // A colour outside the list is listed too, so the current one is never unmarked.
      const own = [...new Set(inks)].filter((ink) => !palette.some((choice) => choice.value === ink));
      const choices = [
        ...palette,
        ...own.map((hex) => ({ value: hex, label: "color.ownValue" as const, vars: { hex } })),
      ];
      return {
        title: "properties.textColour",
        layout: "list",
        choices,
        current: new Set(inks).size === 1 ? inks[0]! : "",
        pick: (value) => {
          if (choices.some((choice) => choice.value === value)) {
            setTextColor(ctx.board, ctx.ids, value === "auto" ? null : value);
          }
        },
      };
    },
  },
];
