import type { Widget } from "@remo/model";
import {
  COMMANDS,
  commandRefusal,
  registryCommand,
  runCommand,
  runCommandAction,
  SEARCH_IN_CONTEXT_MENU,
  shortcutLabel,
  type Command,
  type CommandContext,
  type MenuSubject,
} from "../commands";
import type { MenuItem } from "../ContextMenu";
import type { TranslationKey } from "../i18n";
import { selectedWidgets } from "../commandRefusal";
import { commandApplies, MENUS, type MenuEntry, type MenusFile } from "./menus";

/**
 * Menu rows built from `menus.json` (ADR-322 §5, T322 C).
 *
 * The file decides which rows a menu has, in which groups and submenus; the registry
 * decides what each row says and does. A row that has nothing to offer here (a colour
 * grid for an object without a colour) is left out, a submenu with nothing left in it
 * disappears, and in a read-only room only the rows that read stay.
 */

type T = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** Which `menus.json` context a selection opens (ADR-321 §1). */
export function menuContextFor(widgets: readonly Widget[], file: MenusFile = MENUS): string {
  if (widgets.length !== 1) return "multi";
  const widget = widgets[0]!;
  if (widget.type === "frame" && widget.layout?.kind === "table" && widget.layout.active !== false) return "table";
  return file.contexts[widget.type] ? widget.type : "other";
}

/** One registry command as a menu row (ADR-050, ADR-267 §3). */
export function commandRow(command: Command, context: CommandContext, t: T): MenuItem | null {
  if (command.visible && !command.visible(context)) return null;
  const grid = command.grid?.(context) ?? null;
  if (command.grid && !grid) return null;
  const refusal = commandRefusal(command, context);
  return {
    commandId: command.id,
    label: t(command.menuTitle ?? (command.label(context) as TranslationKey)),
    icon: command.icon,
    shortcut: command.shortcut ? shortcutLabel(command.shortcut) : undefined,
    danger: command.danger,
    disabled: refusal !== null,
    reason: refusal ? t(refusal) : undefined,
    action: grid ? undefined : () => runCommand(command, context),
    grid: grid
      ? {
          title: t(grid.title),
          layout: grid.layout,
          choices: grid.choices.map((choice) => ({ value: choice.value, label: t(choice.label, choice.vars) })),
          current: grid.current,
          pick: (value) => runCommandAction(command.id, context, "menu", () => grid.pick(value)),
          reset: grid.reset
            ? { label: t(grid.reset.label), active: grid.reset.active, pick: () => runCommandAction(command.id, context, "menu", () => grid.reset?.pick()) }
            : undefined,
        }
      : undefined,
  };
}

/** "Find an action ⌘K" — a chrome command offered in every object menu (T6, T7). */
export function searchMenuItem(t: T): MenuItem | null {
  if (!SEARCH_IN_CONTEXT_MENU) return null;
  const search = registryCommand("search.open");
  const chrome = search && "title" in search ? search : null;
  if (!chrome) return null;
  return {
    commandId: chrome.id,
    label: t(chrome.title),
    icon: chrome.icon,
    shortcut: chrome.shortcut,
    action: () => chrome.run({ can: {}, run: () => undefined }),
  };
}

export interface MenuRowsOptions {
  context: CommandContext;
  t: T;
  /** A read-only room keeps only these rows (ADR-093). */
  readOnly?: (commandId: string) => boolean;
  /** Per-id changes a menu needs: paste on the canvas lands at the click point. */
  override?: Record<string, Partial<MenuItem>>;
}

/** The groups of one context, ready for `ContextMenu`. Empty groups are dropped. */
export function menuGroups(contextName: string, options: MenuRowsOptions, file: MenusFile = MENUS): MenuItem[][] {
  const { context, t, readOnly, override } = options;
  const subject: MenuSubject =
    contextName === "canvas" ? { kind: "canvas" } : { kind: "objects", widgets: selectedWidgets(context) };

  const row = (id: string): MenuItem | null => {
    if (readOnly && !readOnly(id)) return null;
    const base =
      id === "search.open"
        ? searchMenuItem(t)
        : (() => {
            const command = COMMANDS.find((entry) => entry.id === id);
            // A context lists what its kind of object could ever do; this selection may be
            // narrower — two pictures have no text and no style to paste (ADR-367).
            return command && (!context.ids.length || commandApplies(command, subject)) ? commandRow(command, context, t) : null;
          })();
    return base ? { ...base, ...override?.[id] } : null;
  };

  return configuredMenuGroups(contextName, row, t, file);
}

/** Build the same menu structure for commands that bind to a table or kanban part. */
export function configuredMenuGroups(
  contextName: string,
  row: (id: string) => MenuItem | null,
  t: T,
  file: MenusFile = MENUS,
): MenuItem[][] {
  const spec = file.contexts[contextName];
  if (!spec) return [];
  const entries = (list: MenuEntry[], depth: number): MenuItem[] =>
    list.flatMap((entry): MenuItem[] => {
      if (typeof entry !== "string") {
        const [a, b] = entry.pair.map(row);
        if (a && b) return [{ ...a, pairedWithNext: true }, b];
        return [a, b].filter((item): item is MenuItem => item !== null);
      }
      if (!entry.startsWith("@")) {
        const item = row(entry);
        if (item?.grid && depth > 0) {
          const grid = item.grid;
          const choices: MenuItem[] = grid.choices.map((choice) => ({
            label: choice.label,
            checked: choice.value === grid.current,
            action: () => grid.pick(choice.value),
          }));
          if (grid.reset) {
            choices.push({ label: grid.reset.label, checked: grid.reset.active, action: grid.reset.pick });
          }
          return [{ ...item, grid: undefined, submenu: { groups: [choices] } }];
        }
        return item ? [item] : [];
      }
      const sub = file.submenus[entry.slice(1)];
      if (!sub || depth >= 2) return [];
      const items = entries(sub.items, depth + 1);
      if (!items.length) return [];
      return [
        {
          label: t(sub.label),
          icon: sub.icon,
          disabled: items.every((item) => item.disabled),
          submenu: { groups: [items] },
        },
      ];
    });

  return spec.menu
    .map((group): MenuItem[] => {
      if (Array.isArray(group)) return entries(group, 0);
      const buttons = entries(group.icons, 0);
      return buttons.length ? [{ label: t("menu.clipboard"), iconRow: buttons }] : [];
    })
    .filter((items) => items.length > 0);
}
