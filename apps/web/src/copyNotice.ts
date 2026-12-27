import { expandGroups, kindOf, type Widget } from "@remo/model";
import { countText, type CountKey, type Lang, type TranslationKey } from "./i18n";

/**
 * What a copy, a cut or a duplicate says about the objects that did not go with the rest
 * (ADR-373). Every reason is a sentence of its own, so a timer and a line in one selection
 * are both explained.
 */

interface Words {
  t: (key: TranslationKey) => string;
  lang: Lang;
}

const isTimer = (widget: Widget) => Boolean(kindOf(widget.type).single);
const isLine = (widget: Widget) => widget.type === "connector";

function sentences(timer: string | null, lines: Array<[CountKey, number]>, lang: Lang): string | null {
  const said = lines.filter(([, n]) => n > 0).map(([key, n]) => countText(lang, key, n));
  return [...(timer ? [timer] : []), ...said].join(". ") || null;
}

/**
 * After a copy or a duplicate. Only a line the person selected is worth a word: a line that
 * was never selected simply stays where it is.
 */
export function copyNotice(
  left: readonly Widget[],
  all: readonly Widget[],
  ids: readonly string[],
  { t, lang }: Words,
): string | null {
  const selected = new Set(expandGroups(all, ids));
  const lines = left.filter((widget) => isLine(widget) && selected.has(widget.id)).length;
  return sentences(left.some(isTimer) ? t("copy.timerSkipped") : null, [["linesSkipped", lines]], lang);
}

/** After a cut: what stayed in the room, and the lines that went without reaching the clipboard. */
export function cutNotice(
  { stayed, lost }: { stayed: readonly Widget[]; lost: readonly Widget[] },
  { t, lang }: Words,
): string | null {
  return sentences(
    stayed.some(isTimer) ? t("copy.timerStays") : null,
    [["linesStayed", stayed.filter(isLine).length], ["linesLost", lost.length]],
    lang,
  );
}
