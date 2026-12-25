import { canUnlock, lockAuthorName, type Widget } from "@remo/model";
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
