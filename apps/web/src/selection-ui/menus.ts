import type { IconName } from "@remo/ui";
import { AXIS_COMMANDS, type AxisTarget } from "../commandsAxis";
import { COMMANDS, type Command, type MenuSubject } from "../commands";
import { KANBAN_COMMANDS } from "../commandsKanban";
import { TABLE_CELL_COMMANDS } from "../commandsTableCell";
import type { TranslationKey } from "../i18n";
import { BAR_BUTTON_LIMIT, BAR_CONTROLS, type BarContext, type BarControlId } from "./barControls";
import raw from "./menus.json";

/**
 * The composition and order of every object menu (ADR-322 §5, T322 B).
 *
 * `menus.json` is the owner's file: which commands a menu shows, in which groups, which
 * of them sit in a submenu. Surfaces render it and do not decide order. This module reads
 * the file and answers the questions the build checks: does every id exist, is it the
 * right kind for this menu, does the menu stay within its limits (ADR-322 §3).
 */

/** A command id, or two commands that share one row ("← Left · Right →"). */
export type MenuEntry = string | { pair: [string, string] };
/** A group of rows, or one row of icon buttons (the clipboard row, ADR-322 §4). */
export type MenuGroup = MenuEntry[] | { icons: string[] };

/** What a menu acts on; it decides which half of the registry its ids come from. */
export type MenuScope =
  | "object"
  | "canvas"
  | AxisTarget
  | "table.cell"
  | "kanban.card"
  | "kanban.cell"
  | "kanban.body";

export interface MenuContextSpec {
  scope: MenuScope;
  bar?: BarControlId[];
  menu: MenuGroup[];
}

export interface SubmenuSpec {
  label: TranslationKey;
  icon: IconName;
  items: MenuEntry[];
}

export interface MenusFile {
  submenus: Record<string, SubmenuSpec>;
  contexts: Record<string, MenuContextSpec>;
  auxiliaryBars: Pick<Record<BarContext, BarControlId[]>, "textEditor" | "stickerSheet">;
}

export const MENUS = raw as unknown as MenusFile;

export function barOrder(context: BarContext, file: MenusFile = MENUS): readonly BarControlId[] {
  if (context === "textEditor" || context === "stickerSheet") return file.auxiliaryBars[context];
  return file.contexts[context]?.bar ?? [];
}

/** Rows above the fold (ADR-322 §3): an object's menu, and a part's (axis, cell, card). */
export const OBJECT_ROW_LIMIT = 12;
export const PART_ROW_LIMIT = 8;
/** Submenus may hold a submenu once more, never deeper (owner, answer 3). */
export const SUBMENU_DEPTH_LIMIT = 2;

/** The search row is a chrome command offered in every object menu (T6, T7). */
const SEARCH_ID = "search.open";

/** The kanban targets a part's menu may show: a cell also offers the whole kanban's rows. */
export const KANBAN_TARGETS: Partial<Record<MenuScope, readonly string[]>> = {
  "kanban.card": ["card"],
  "kanban.cell": ["cell", "kanban"],
  "kanban.body": ["kanban"],
};

/** Whether `id` belongs in a menu of this scope. */
export function idFitsScope(id: string, scope: MenuScope): boolean {
  if (scope === "object" || scope === "canvas") {
    return id === SEARCH_ID || COMMANDS.some((command) => command.id === id && command.surfaces.includes("menu"));
  }
  if (scope === "table.cell") return TABLE_CELL_COMMANDS.some((command) => command.id === id);
  const kanbanTargets = KANBAN_TARGETS[scope];
  if (kanbanTargets) return KANBAN_COMMANDS.some((command) => command.id === id && kanbanTargets.includes(command.target));
  return AXIS_COMMANDS.some((command) => command.id === id && Boolean(command.label[scope as AxisTarget]));
}

/** Whether the command belongs in a menu about this subject (ADR-322 §2). */
export function commandApplies(command: Command, subject: MenuSubject): boolean {
  if (command.applies) return command.applies(subject);
  return subject.kind === "objects" && subject.widgets.length > 0;
}

function entryIds(entry: MenuEntry): string[] {
  return typeof entry === "string" ? [entry] : [...entry.pair];
}

function groupEntries(group: MenuGroup): MenuEntry[] {
  return Array.isArray(group) ? group : group.icons;
}

/** Every command id a context can reach, its submenus included, in reading order. */
export function reachableIds(file: MenusFile, context: string): string[] {
  const spec = file.contexts[context];
  if (!spec) return [];
  const out: string[] = [];
  const visit = (entries: MenuEntry[], seen: Set<string>) => {
    for (const entry of entries) {
      for (const id of entryIds(entry)) {
        if (id.startsWith("@")) {
          const name = id.slice(1);
          if (seen.has(name)) continue;
          const sub = file.submenus[name];
          if (sub) visit(sub.items, new Set([...seen, name]));
        } else {
          out.push(id);
        }
      }
    }
  };
  for (const group of spec.menu) visit(groupEntries(group), new Set());
  return out;
}

/** Rows a person sees before opening anything: an icon row is one row, a pair is one. */
export function topLevelRows(spec: MenuContextSpec): number {
  return spec.menu.reduce((rows, group) => rows + (Array.isArray(group) ? group.length : 1), 0);
}

/** How deep the submenus of one entry list go. */
function depthOf(file: MenusFile, entries: MenuEntry[], seen: Set<string>): number {
  let deepest = 0;
  for (const entry of entries) {
    for (const id of entryIds(entry)) {
      if (!id.startsWith("@")) {
        if (COMMANDS.some((command) => command.id === id && command.grid)) {
          deepest = Math.max(deepest, 1);
        }
        continue;
      }
      const name = id.slice(1);
      const sub = file.submenus[name];
      if (!sub || seen.has(name)) continue;
      deepest = Math.max(deepest, 1 + depthOf(file, sub.items, new Set([...seen, name])));
    }
  }
  return deepest;
}

function isDanger(id: string): boolean {
  return (
    COMMANDS.find((command) => command.id === id)?.danger === true ||
    AXIS_COMMANDS.find((command) => command.id === id)?.group === "danger" ||
    KANBAN_COMMANDS.find((command) => command.id === id)?.group === "danger"
  );
}

/**
 * Everything wrong with the file, in words; an empty list means it can ship.
 *
 * Unknown ids and submenus, ids of the wrong half of the registry, a cycle or a third
 * level of submenus, a menu over its row limit, a dangerous command that is not alone
 * at the very end, an icon row outside an object menu, and a duplicate row.
 */
export function menuProblems(file: MenusFile): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(file)) {
    if (!["$schema", "$comment", "submenus", "contexts", "auxiliaryBars"].includes(key)) problems.push(`unknown key ${key}`);
  }
  for (const [name, ids] of Object.entries(BAR_CONTROLS)) {
    const bar = barOrder(name as BarContext, file);
    const limit = name === "sticky_note" ? 8 : BAR_BUTTON_LIMIT;
    if (bar.length > limit) problems.push(`${name}: bar has ${bar.length} buttons, limit ${limit}`);
    if (bar.at(-1) !== "more") problems.push(`${name}: bar must end with more`);
    if (new Set(bar).size !== bar.length) problems.push(`${name}: duplicate bar control`);
    for (const id of bar) {
      if (!(ids as readonly BarControlId[]).includes(id)) problems.push(`${name}: unknown bar control ${id}`);
    }
  }
  for (const [name, sub] of Object.entries(file.submenus)) {
    if (!sub.items.length) problems.push(`submenu ${name}: empty`);
    for (const entry of sub.items) {
      for (const id of entryIds(entry)) {
        if (id.startsWith("@") && !file.submenus[id.slice(1)]) problems.push(`submenu ${name}: unknown submenu ${id}`);
      }
    }
  }
  for (const [name, spec] of Object.entries(file.contexts)) {
    const isObject = spec.scope === "object" || spec.scope === "canvas";
    const limit = isObject ? OBJECT_ROW_LIMIT : PART_ROW_LIMIT;
    const rows = topLevelRows(spec);
    if (rows > limit) problems.push(`${name}: ${rows} rows, limit ${limit}`);
    const depth = depthOf(file, spec.menu.flatMap(groupEntries), new Set());
    if (depth > SUBMENU_DEPTH_LIMIT) problems.push(`${name}: submenus ${depth} deep, limit ${SUBMENU_DEPTH_LIMIT}`);
    for (const group of spec.menu) {
      if (!Array.isArray(group) && spec.scope !== "object") problems.push(`${name}: an icon row outside an object menu`);
      if (!groupEntries(group).length) problems.push(`${name}: empty group`);
      for (const entry of groupEntries(group)) {
        for (const id of entryIds(entry)) {
          if (id.startsWith("@")) {
            if (!isObject && spec.scope !== "table.column" && spec.scope !== "table.row") {
              problems.push(`${name}: submenu ${id} in a part's menu`);
            }
            else if (!file.submenus[id.slice(1)]) problems.push(`${name}: unknown submenu ${id}`);
          }
        }
      }
    }
    const ids = reachableIds(file, name);
    for (const id of ids) {
      if (!idFitsScope(id, spec.scope)) problems.push(`${name}: ${id} is not a ${spec.scope} menu command`);
    }
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    for (const id of new Set(duplicates)) problems.push(`${name}: ${id} appears twice`);
    const flat = spec.menu.flatMap((group) => groupEntries(group).flatMap(entryIds));
    flat.forEach((id, index) => {
      if (!isDanger(id)) return;
      const last = spec.menu[spec.menu.length - 1]!;
      const alone = Array.isArray(last) && last.length === 1 && last[0] === id;
      if (index !== flat.length - 1 || !alone) problems.push(`${name}: ${id} must be alone in the last group`);
    });
  }
  return problems;
}

/** A row of a part's menu: one command, or two that share a row. */
export type PartRow = string | [string, string];

/**
 * A part's menu — an axis, a kanban card, cell or body — as ids per group, in the file's
 * order (T322 C4). Parts have no icon rows and no submenus (`menuProblems` refuses them),
 * so the surfaces that draw them only bind each id to its write.
 */
export function partGroups(context: string, file: MenusFile = MENUS): PartRow[][] {
  const spec = file.contexts[context];
  if (!spec) return [];
  return spec.menu
    .filter((group): group is MenuEntry[] => Array.isArray(group))
    .map((group) => group.map((entry) => (typeof entry === "string" ? entry : ([...entry.pair] as [string, string]))));
}
