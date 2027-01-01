import type { TranslationKey } from "./i18n";

/** `ROOM_TITLE_MAX` of the server. */
const LIMIT = 120;

/** The name of a room's copy, in the language of the interface (ADR-375). */
export function copyTitle(
  title: string,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  const base = Array.from(title.trim() || t("board.untitled"));
  const room = LIMIT - Array.from(t("board.copyTitle", { title: "" })).length;
  const kept = base.length > room ? `${base.slice(0, room - 1).join("").trimEnd()}…` : base.join("");
  return t("board.copyTitle", { title: kept });
}
