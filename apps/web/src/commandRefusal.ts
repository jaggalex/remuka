import { canUnlock, expandGroups, kindOf, lockAuthorName, type Widget } from "@remo/model";
import type { Command, CommandContext } from "./commands";
import type { TranslationKey } from "./i18n";

/**
 * Why a command cannot run right now, or null when it can (ADR-367).
 *
 * The one answer every surface asks: the canvas menu, the bar, the properties panel, the
 * command search and the keys. The order is what the person can act on: first their own
 * right to write, then the lock, then what the command itself needs from the selection.
 */
export function commandRefusal(command: Command, ctx: CommandContext): TranslationKey | null {
  if (ctx.blocked && command.needs !== "read") return ctx.blocked;
  const selected = selectedWidgets(ctx);
  if (
    command.needs === "unlocked" &&
    allLocked(selected) &&
    (command.applies?.({ kind: "objects", widgets: selected }) ?? true)
  ) {
    return "search.locked";
  }
  if (command.enabled(ctx)) return null;
  const why = command.unavailable;
  return (typeof why === "function" ? why(ctx) : why) ?? "search.needSelection";
}

export function selectedWidgets(ctx: Pick<CommandContext, "ids" | "widgets">): Widget[] {
  return ctx.ids
    .map((id) => ctx.widgets.find((widget) => widget.id === id))
    .filter((widget): widget is Widget => Boolean(widget));
}

/** A mixed selection is not locked: its commands act on the unlocked half (ADR-040). */
export function allLocked(widgets: readonly Widget[]): boolean {
  return widgets.length > 0 && widgets.every((widget) => widget.locked);
}

/** Said when a selection is one a copy cannot take at all (ADR-373). */
export type CopyRefusal = "copy.lineAlone" | "copy.timerOnly";

/**
 * Why this selection cannot be copied, cut or duplicated, or null when some of it can.
 *
 * A line is copied only with both of its objects, and the room's one timer never is; a
 * selection with anything else in it is copied without them. `copyScope` in the document
 * makes the same choice for the fragment itself.
 */
export function copyRefusal(ctx: Pick<CommandContext, "ids" | "widgets">): CopyRefusal | null {
  const taken = (widget: Widget) => widget.type !== "connector" && !kindOf(widget.type).single;
  const selected = selectedWidgets(ctx);
  if (!selected.length || selected.some(taken)) return null;
  if (selected.some((widget) => widget.groupId)) {
    const whole = selectedWidgets({ ids: expandGroups(ctx.widgets, ctx.ids), widgets: ctx.widgets });
    if (whole.some(taken)) return null;
  }
  return selected.some((widget) => kindOf(widget.type).single) ? "copy.timerOnly" : "copy.lineAlone";
}

/** The first lock among these that this person may not release, if any (ADR-107). */
export function foreignLock(
  widgets: readonly Widget[],
  ctx: Pick<CommandContext, "actor" | "canManage">,
): Widget | null {
  return widgets.find((widget) => widget.locked && !canUnlock(widget, ctx.actor.id, ctx.canManage)) ?? null;
}

type T = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/**
 * The line a surface shows once for a wholly locked selection: how to unlock it, or who
 * can when the lock is someone else's. Null when nothing is stopped by a lock.
 */
export function lockLine(
  widgets: readonly Widget[],
  ctx: Pick<CommandContext, "actor" | "canManage">,
  t: T,
): string | null {
  if (!allLocked(widgets)) return null;
  const foreign = foreignLock(widgets, ctx);
  return foreign
    ? t("lock.refused", { name: lockAuthorName(foreign) || t("lock.authorUnknown") })
    : t("search.locked");
}
