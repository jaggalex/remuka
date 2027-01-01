import type { SelectionCommandSurface } from "@remo/metrics";
import { executeSelectionCommand, selectionTarget } from "./selection-ui/commandExecution";
import type { BoardDocument, StyleSnapshot } from "@remo/doc";
import {
  TONE_LEVELS,
  TONES,
  type ColorLevel,
  type Widget,
} from "@remo/model";
import type { IconName } from "@remo/ui";
import type { TranslationKey } from "./i18n";
import { CHROME_COMMANDS } from "./commandsChrome";
import { reactionOf } from "./reactions";
import { KANBAN_COMMANDS, type KanbanCommand } from "./commandsKanban";
import { AXIS_COMMANDS, type AxisCommand } from "./commandsAxis";
import { colorName } from "./object-panel/colorWindowData";

// The chrome list lives in its own module for the size ratchet; this file remains the
// registry's public surface, so every consumer still imports one thing.
export { CHROME_COMMANDS } from "./commandsChrome";

/**
 * What can be done with the current selection (ADR-050).
 *
 * Before this list existed the same fifteen actions were written three times: as
 * context-menu items, as keyboard branches, and as buttons in the right panel — with
 * the "is it available" question answered separately in each place. The panel even had
 * its own copy of the group predicate, which is the kind of duplicate that starts
 * disagreeing the day a rule changes.
 *
 * The list is the single answer. It holds the document-level commands; the app passes
 * in the few things only it can do (clipboard, selection, opening the editor).
 */
export interface CommandContext {
  board: BoardDocument;
  widgets: readonly Widget[];
  /** The selection the command applies to. */
  ids: readonly string[];
  /** Clipboard lives in the app: it needs the system clipboard and a selection. */
  copy: (ids: readonly string[]) => void;
  cut: (ids: readonly string[]) => void;
  duplicate: (ids: readonly string[]) => void;
  /** Select these ids (grouping selects the new group, duplicate the copies). */
  select: (ids: string[]) => void;
  /** Ask for confirmation before removing these ids; the app owns the dialog. */
  deleteSelection?: (ids: readonly string[]) => void;
  /** Paste the current clipboard fragment or plain text. */
  paste: () => void;
  /** Open the Info card for one object, at the pointer. */
  info: (widget: Widget) => void;
  /** Copy a board deep link to one object (ADR-103); the app owns the URL. */
  copyLink?: (id: string) => void;
  /** Copy/paste of a look, shared across the session. */
  styleClipboard: {
    get: () => StyleSnapshot | null;
    set: (snapshot: StyleSnapshot) => void;
  };
  /** Who is acting; the author lock needs the id, not just the display name (ADR-107). */
  actor: { id: string | null; name: string };
  /** A board manager may release anyone's lock (ADR-107). */
  canManage: boolean;
  /** Explain a refusal caused by another person's lock; the app owns the notice. */
  refuseUnlock: (authorName: string) => void;
  /** Open the tidy preview for these ids; the app owns the dialog and the plan. */
  tidy?: (ids: readonly string[]) => void;
  /** Open the inline editor for one object; editing is the canvas's business. */
  editText?: (id: string) => void;
  /** Open the side panel on the selection's properties (ADR-321): the explicit way in. */
  openProperties?: () => void;
  /** Download an image's original; absent without `board.export` (ADR-275). */
  downloadOriginal?: (fileId: string) => void;
  /** Join two selected objects, or start a line from one (ADR-080, ADR-367). */
  connect?: () => void;
  /** Why this person cannot write now: a reader, or a full offline queue. Absent when they can. */
  blocked?: TranslationKey;
  /** Words a command writes into the document (a table's placeholder axes, T322 C4). */
  t?: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  /** A short notice after a command ("Table removed, cells kept"); the app owns it. */
  notice?: (text: string) => void;
}

/** A key combination, in the shape the keydown handler can match. */
export interface Shortcut {
  /** `event.key`, lower-cased. Several keys mean "either". */
  key: string | readonly string[];
  /**
   * `event.code`: the key is also found by its place (ADR-378). «]» types «}» with Shift and
   * «ъ» in the Russian layout. A sign with a meaning of its own goes first: see `typedSign`.
   */
  code?: string;
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod?: boolean;
  shift?: boolean;
  /** ⌥ (Alt). A key without it does not fire with ⌥ held, so ⌥↵ is not ↵ (ADR-321). */
  alt?: boolean;
  /**
   * Claim the key even when the command would do nothing.
   *
   * Copy with an empty selection must fall through to the browser, but ⌘G must not
   * open the browser's "find next". That difference is a decision, so it is written
   * down per command instead of being an accident of branch order.
   */
  always?: boolean;
}

/**
 * Where a command is offered (ADR-050, ADR-266).
 *
 * `menu` and `panel` are the object surfaces. `header` is a chrome menu built by
 * intent; `palette` is the command search (T7). The registry is one list: a menu item
 * that is not here cannot be rendered.
 */
export type CommandSurface = "menu" | "panel" | "header" | "palette";

/** What a command is for, and therefore which menu it appears in (ADR-266 §1.1). */
export type CommandIntent = "invite" | "run" | "agent" | "room" | "account" | "canvas" | "deck" | "help";

/**
 * The group a canvas menu row belongs to, in the order the mockup reads them
 * (ADR-267 §3): what the object is for, the clipboard, its place on the board, and
 * the one dangerous action last. A row carries its group instead of the menu holding
 * a list of ids, so adding a command cannot land it between two unrelated groups.
 */
export type CommandGroup = "main" | "clipboard" | "arrange" | "danger";

/** The groups in reading order; the danger group is always last (ADR-267 §3). */
export const COMMAND_GROUPS: readonly CommandGroup[] = ["main", "clipboard", "arrange", "danger"];

/** One swatch of a grid a command opens instead of acting at once. */
export interface CommandGridChoice {
  /** The value the command writes (a stored hex). */
  value: string;
  /** The colour's word — the same key the colour window uses (ADR-127). */
  label: TranslationKey;
  vars?: Record<string, string | number>;
}

/**
 * A submenu a menu row opens: the palette grid of ADR-267 §3.
 *
 * The grid is data on the command, not markup in the menu: the palette, the current
 * value and the document write stay in the registry, so the context menu and the
 * column menu cannot offer different swatches for the same colour.
 */
export interface CommandGrid {
  title: TranslationKey;
  /**
   * Colour swatches (the default), or a list of named values with the current one
   * checked — a shadow level, a text size (ADR-322 §1). One submenu, two looks.
   */
  layout?: "swatches" | "list";
  choices: readonly CommandGridChoice[];
  /** The current value as lower-case hex, or "" when the selection disagrees. */
  current: string;
  pick: (value: string) => void;
  /** A named choice under the grid, e.g. "Same as the column" (ADR-267 §2.1). */
  reset?: { label: TranslationKey; active: boolean; pick: () => void };
}

/** Words people type when they mean a command, in both interface languages. */
export interface CommandSynonyms {
  ru: readonly string[];
  en: readonly string[];
}

/** What the person may do right now; the app decides, the registry only reads. */
export type ChromeAbility =
  | "rename"
  | "export"
  | "import"
  | "duplicate"
  | "delete"
  | "access"
  | "externalAgent"
  | "facilitate"
  | "agents"
  | "askAgents"
  | "apps"
  | "signedIn"
  | "support"
  | "templates"
  /** The installation has a guide of its own (`/config` `docs.origin`, ADR-284). */
  | "docs"
  /** This is a room screen: the command search exists here (T7). */
  | "search"
  /** The person may change room-level settings (owner or co-owner). */
  | "manage"
  /** The person may create objects on the canvas (T8 «More»). */
  | "create"
  /** The person may take part in comments (T8 «More»). */
  | "comment"
  /** The room has at least one slide: the run action starts instead of explaining. */
  | "deckSlides"
  /** A section of the room has two-sided notes: a quiz has something to ask. */
  | "quizCards";

/**
 * The chrome command's world: flags it may read and the one way to run a command.
 *
 * Handlers live in the app, by id, so the menu, the palette and any future surface
 * dispatch the same action. A command never holds a callback of its own.
 */
export interface ChromeContext {
  can: Partial<Record<ChromeAbility, boolean>>;
  run: (id: string) => void;
}

export interface ChromeCommand {
  id: string;
  title: TranslationKey;
  icon?: IconName;
  synonyms: CommandSynonyms;
  intent: CommandIntent;
  surfaces: readonly CommandSurface[];
  /** Shown, not handled, here: the keymap stays the owner of the key (ADR-050). */
  shortcut?: string;
  danger?: boolean;
  /** A room with no agents or apps does not show a dead row; search still finds it. */
  hideWhenUnavailable?: boolean;
  /** Only in the account menu below 900 px, where the header hides the control. */
  narrowOnly?: boolean;
  /** No row in a menu: a face of the reaction row, or a command only the search finds. */
  inMenu?: false;
  available: (ctx: ChromeContext) => true | { reason: TranslationKey };
  run: (ctx: ChromeContext) => void;
}

/**
 * What a menu is about (ADR-322 §2): selected objects, or the empty canvas. A command's
 * `applies` answers "could this ever be done here" — not "can it be done right now",
 * which is `enabled` — so `menus.json` can be checked against it without a live board.
 */
export type MenuSubject =
  | { kind: "objects"; widgets: readonly Widget[] }
  | { kind: "canvas" };

export interface Command {
  id: string;
  /** Where the command belongs in a menu at all; absent means "any selected objects". */
  applies?: (subject: MenuSubject) => boolean;
  /**
   * Whether the row is there for this very selection (ADR-364): a one-sided sticker has no
   * other side to look at. `applies` answers for the kind of object, and `menus.json` is
   * checked against that.
   */
  visible?: (ctx: CommandContext) => boolean;
  /**
   * What running it means (ADR-322 §1): an action (the default), or a choice of one of
   * several values — a value command has a `grid` instead of a `run`, and the search
   * offers each value as its own row.
   */
  kind?: "command" | "value";
  /** i18n key, resolved by the caller (a lock reads Lock or Unlock). */
  label: (ctx: CommandContext) => string;
  /** Which canvas-menu group the row sits in (ADR-267 §3). */
  group: CommandGroup;
  /** The 16 px icon of the row (ADR-265 §3.7). */
  icon?: IconName;
  /**
   * The title of this command's submenu, when it opens one instead of acting.
   *
   * The menu's own title is about the target ("Sticky note", "3 objects") and comes from
   * `boardMenu.ts`, because it names what was right-clicked, not what can be done.
   */
  menuTitle?: TranslationKey;
  /** The key combination that runs it, if any. */
  shortcut?: Shortcut;
  surfaces: readonly CommandSurface[];
  /** Words people type when they mean it, in both interface languages (ADR-266 §1.2). */
  synonyms: CommandSynonyms;
  danger?: boolean;
  /**
   * What the command asks of the person and the object (ADR-367): `read` runs for a reader
   * too, `unlocked` changes what a lock protects. Absent means the right to write only.
   */
  needs?: "read" | "unlocked";
  /** The command's own condition. Surfaces ask `commandRefusal`, which adds rights and locks. */
  enabled: (ctx: CommandContext) => boolean;
  /**
   * Why the command is greyed out right now, in words (ADR-266 §1.2). Every surface shows
   * it; a command without one falls back to "Select an object first".
   */
  unavailable?: TranslationKey | ((ctx: CommandContext) => TranslationKey);
  /**
   * A grid this row opens rather than a change it makes (ADR-267 §3). A grid row has
   * no `run`: its swatches are what write, which keeps "one descriptor, one action".
   */
  grid?: (ctx: CommandContext) => CommandGrid | null;
  run?: (ctx: CommandContext) => void;
}

/** Run what a command does; a grid row has no action of its own to run. */
export function runCommand(command: Command, ctx: CommandContext, surface: SelectionCommandSurface = "menu"): void {
  if (command.run) runCommandAction(command.id, ctx, surface, () => command.run?.(ctx));
}

export function runCommandAction(
  commandId: string, ctx: CommandContext, surface: SelectionCommandSurface, action: () => void,
): void {
  executeSelectionCommand(ctx.board, selectionTarget(ctx.widgets, ctx.ids), commandId, surface, action, ctx.ids);
}

/**
 * The swatches of a palette grid, seven tones per row in the model's order (ADR-127).
 * The object menu and the bespoke column and card menus both read this.
 */
export function paletteChoices(levels: readonly ColorLevel[]): CommandGridChoice[] {
  return levels.flatMap((level) =>
    TONES.map((tone) => {
      const value = TONE_LEVELS[tone][level as 100 | 300 | 600];
      return { value, label: colorName(value).key };
    }),
  );
}

/**
 * The key shown at the right of a menu row (ADR-267 §3).
 *
 * The product's help and copy already speak ⌘ on every platform, so the menu does too:
 * a second spelling here would make the row disagree with the page it links to.
 */
export function shortcutLabel(shortcut: Shortcut): string {
  const keys = typeof shortcut.key === "string" ? [shortcut.key] : shortcut.key;
  const key = keys[0] ?? "";
  const named: Record<string, string> = {
    arrowleft: "←",
    arrowright: "→",
    arrowup: "↑",
    arrowdown: "↓",
    backspace: "Del",
    delete: "Del",
    enter: "↵",
    " ": "Space",
  };
  const name = named[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return `${shortcut.alt ? "⌥" : ""}${shortcut.shift ? "⇧" : ""}${shortcut.mod ? "⌘" : ""}${name}`;
}

/**
 * "Find an action ⌘K" is a row of the canvas menu since T7 (ADR-266 §1.2): the same
 * registry opens the search, so the row can never point at a dialog that does not exist.
 */
export const SEARCH_IN_CONTEXT_MENU = true;

/*
 * The object half of the list lives in `commandsObject.ts`, split only for the size
 * ratchet. It is re-exported here so every consumer still imports one registry.
 */
export { COMMANDS, hasSelection, isGroupable, selectionHasGroup, singleSelected } from "./commandsObject";
export { commandRefusal } from "./commandRefusal";
import { COMMANDS } from "./commandsObject";
import { commandRefusal } from "./commandRefusal";

/** Commands shown in a given place, in the order they should appear. */
export function commandsFor(surface: CommandSurface, ctx?: CommandContext): Command[] {
  return COMMANDS.filter(
    (command) =>
      command.surfaces.includes(surface) &&
      (surface !== "panel" || !ctx || !commandRefusal(command, ctx)),
  );
}

export function commandById(id: string): Command | undefined {
  return COMMANDS.find((command) => command.id === id);
}

/**
 * How the chrome commands are grouped inside their menu.
 *
 * A menu group is at most seven rows (ADR-265 §3.6); the names are here, once, so a
 * command added to the registry cannot land between two unrelated groups.
 */
const CHROME_GROUP: Record<string, string> = {
  "room.rename": "main",
  "room.appearance": "main",
  "room.settings": "main",
  "room.properties": "main",
  "room.access": "main",
  "room.externalAgent": "main",
  "room.export": "document",
  "room.restore": "document",
  "room.duplicate": "document",
  "room.copyLink": "document",
  "room.versions": "document",
  "room.roomSettings": "main",
  "room.template": "add",
  "room.apps": "add",
  "room.replace": "danger",
  "canvas.addCard": "create",
  "canvas.addTable": "create",
  "canvas.addKanban": "create",
  "canvas.addComment": "create",
  "room.trash": "danger",
  "run.timer": "session",
  "run.vote": "session",
  "run.presentation": "session",
  "run.quiz": "session",
  "run.follow": "session",
  "agent.open": "main",
  "agent.ask": "main",
  "agent.settings": "main",
  "invite.open": "main",
  "account.settings": "main",
  "account.allRooms": "main",
  "home.open": "main",
  "header.agent": "main",
  "header.comments": "main",
  "account.theme.light": "view",
  "account.theme.dark": "view",
  "account.theme.system": "view",
  "account.motion.calm": "view",
  "account.lang.ru": "view",
  "account.lang.en": "view",
  "account.sessions": "people",
  "account.security": "people",
  "account.org": "main",
  "account.support": "people",
  "account.help": "help",
  "help.resetHints": "help",
  "search.open": "help",
  "account.cookies": "help",
  "account.documents": "help",
  "account.docs": "help",
  "account.signOut": "session",
  "account.signIn": "session",
  "account.delete": "danger",
};

const GROUP_ORDER: Record<CommandIntent, readonly string[]> = {
  invite: ["main"],
  run: ["session", "reactions"],
  agent: ["main"],
  room: ["main", "document", "add", "danger"],
  account: ["main", "view", "people", "help", "session", "danger"],
  canvas: ["create"],
  deck: ["main"],
  help: ["main"],
};

/** The group a command belongs to; reactions keep their own row. */
export function commandGroup(command: ChromeCommand): string {
  if (reactionOf(command.id)) return "reactions";
  return CHROME_GROUP[command.id] ?? "main";
}

/** Chrome commands for one intent, in registry order. */
export function chromeCommandsFor(
  intent: CommandIntent,
  options: { narrow?: boolean } = {},
): ChromeCommand[] {
  return CHROME_COMMANDS.filter(
    (command) =>
      command.intent === intent &&
      command.surfaces.includes("header") &&
      (options.narrow || !command.narrowOnly),
  );
}

/**
 * What a menu shows: the intent's commands, minus dead rows and minus the hidden
 * availability ones. Separators are presentation and are inserted by the menu.
 */
export function menuCommands(
  intents: readonly CommandIntent[],
  ctx: ChromeContext,
  options: { narrow?: boolean; includeUnavailable?: boolean } = {},
): ChromeCommand[] {
  const order = [...new Set(intents.flatMap((intent) => GROUP_ORDER[intent]))];
  const rank = (command: ChromeCommand) => {
    const index = order.indexOf(commandGroup(command));
    return index === -1 ? order.length : index;
  };
  return intents
    .flatMap((intent) => chromeCommandsFor(intent, options))
    .filter((command) => command.inMenu !== false)
    .filter((command) => {
      const available = command.available(ctx);
      if (available === true) return true;
      if (command.hideWhenUnavailable) return false;
      return options.includeUnavailable !== false;
    })
    .sort((a, b) => rank(a) - rank(b));
}

/** The reaction row is commands too, so the menu and the search stay one list. */
export function reactionCommands(): ChromeCommand[] {
  return CHROME_COMMANDS.filter((command) => reactionOf(command.id));
}

/** One registry entry by id, object or chrome. */
export function registryCommand(id: string): Command | ChromeCommand | KanbanCommand | AxisCommand | undefined {
  return commandById(id) ?? CHROME_COMMANDS.find((command) => command.id === id) ?? KANBAN_COMMANDS.find(command => command.id === id) ?? AXIS_COMMANDS.find(command => command.id === id);
}

/** The command that owns this key press, or null. */
export function commandForShortcut(event: KeyChord, ctx: CommandContext): Command | null {
  return (
    commandsOnKey(event).find((command) => command.shortcut?.always || !commandRefusal(command, ctx)) ?? null
  );
}

/** Why the key does nothing: its command exists but is refused here (ADR-367). */
export function shortcutRefusal(event: KeyChord, ctx: CommandContext): TranslationKey | null {
  if (commandForShortcut(event, ctx)) return null;
  const command = commandsOnKey(event)[0];
  return command ? commandRefusal(command, ctx) : null;
}

type KeyChord = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey"> & { altKey?: boolean; code?: string };

/** The bracket keys with Shift held. */
const UNSHIFTED: Readonly<Record<string, string>> = { "{": "[", "}": "]" };

/**
 * Whether the press already says what it is, wherever the key stands (ADR-378 §6).
 *
 * The place of «]» types «+» in the German, Spanish and Italian layouts, «=» in Dvorak and
 * «w» in Turkish F: with ⌘ those are the zoom and the close of a browser. The Brazilian
 * layout types «[» there. Letters of other alphabets, accents and dead keys say nothing.
 */
const typedSign = (key: string): boolean => /^[a-z0-9+\-=_*/?.,[\]{}]$/.test(key);

/** Every command of this key press, whether or not it can run. */
export function commandsOnKey(event: KeyChord): Command[] {
  const key = event.key.toLowerCase();
  const mod = event.metaKey || event.ctrlKey;
  return COMMANDS.filter(({ shortcut }) => {
    if (!shortcut) return false;
    if (Boolean(shortcut.mod) !== mod) return false;
    if (Boolean(shortcut.shift) !== event.shiftKey) return false;
    if (Boolean(shortcut.alt) !== Boolean(event.altKey)) return false;
    if (shortcut.code && event.code && !typedSign(key)) return shortcut.code === event.code;
    if (shortcut.code) return shortcut.key === (UNSHIFTED[key] ?? key);
    return typeof shortcut.key === "string" ? shortcut.key === key : shortcut.key.includes(key);
  });
}
