import type { Widget } from "./types";

/**
 * Two-sided sticky notes (ADR-320) and slide notes (ADR-337).
 *
 * The frame's confirmed side is board state, not a widget field: one `meta` key per
 * shown frame. The back text is a second `Y.Text` under `${id}#back`, and a slide's
 * notes are `${id}#notes`; a widget only carries the materialised copies for painting.
 */

/** `meta` key prefix for a frame whose answers are shown. */
export const ANSWERS_PREFIX = "answers:";

/** The `meta` key that records a frame's shown state. */
export function answersKey(frameId: string): string {
  return `${ANSWERS_PREFIX}${frameId}`;
}

/** The frame id in an `answers:` key, or null for any other `meta` key. */
export function frameIdOfAnswersKey(key: string): string | null {
  if (!key.startsWith(ANSWERS_PREFIX)) return null;
  const frameId = key.slice(ANSWERS_PREFIX.length);
  return frameId || null;
}

/** Suffix of the second `Y.Text` in `texts`; the front text keeps the bare id. */
export const BACK_TEXT_SUFFIX = "#back";

/**
 * Suffix of a slide's notes (ADR-337).
 *
 * Notes are one more text, not a new object: any widget can be a slide, so any widget
 * may own a `#notes` value. The key belongs to the same registry as the back side so
 * cleanup, backup restore, the clipboard and the audit never have to know the suffix.
 */
export const NOTES_TEXT_SUFFIX = "#notes";

/**
 * Every extra text this build knows, longest suffix first.
 *
 * The order is the "longest match" rule: a suffix list that later grows to overlapping
 * entries must strip the most specific one.
 */
export const EXTRA_TEXT_SUFFIXES = [NOTES_TEXT_SUFFIX, BACK_TEXT_SUFFIX] as const;

/** The `texts` key of a widget's back side. */
export function backTextKey(widgetId: string): string {
  return `${widgetId}${BACK_TEXT_SUFFIX}`;
}

/** The `texts` key of a slide's notes. */
export function notesTextKey(widgetId: string): string {
  return `${widgetId}${NOTES_TEXT_SUFFIX}`;
}

/**
 * The widget id behind a `texts` key, or null for a malformed key.
 *
 * A bare id is the front text; either registered suffix names the same widget. `#` is
 * the registry separator, so an id that still contains one after the strip is not a
 * widget id but a broken key.
 */
export function widgetIdOfTextKey(key: string): string | null {
  if (!key) return null;
  for (const suffix of EXTRA_TEXT_SUFFIXES) {
    if (!key.endsWith(suffix)) continue;
    const widgetId = key.slice(0, -suffix.length);
    return widgetId && !widgetId.includes("#") ? widgetId : null;
  }
  return key.includes("#") ? null : key;
}

/** Which side a two-sided sticker currently draws. */
export type StickySide = "front" | "back";

/** The materialised back text makes a sticker two-sided; whitespace does not. */
export function hasBackSide(widget: Pick<Widget, "type" | "backContent">): boolean {
  return (
    widget.type === "sticky_note" &&
    typeof widget.backContent === "string" &&
    widget.backContent.trim().length > 0
  );
}

/**
 * The side a sticker draws (ADR-320 §3).
 *
 * Only a two-sided `sticky_note` whose direct `parentId` names a shown frame draws the
 * back. A table `cell` adds no parent; a nested frame has its own key.
 */
export function sideOf(
  widget: Pick<Widget, "type" | "parentId">,
  hasBack: boolean,
  answered: ReadonlySet<string>,
): StickySide {
  if (widget.type !== "sticky_note" || !hasBack || !widget.parentId) return "front";
  return answered.has(widget.parentId) ? "back" : "front";
}
