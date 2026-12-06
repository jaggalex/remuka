/**
 * Keys of the extra texts beside a widget's front text (ADR-320, ADR-337).
 *
 * The sync service runs the source `.ts` packages only through the Vite/Vitest
 * transpiler; plain Node imports of `@remo/model` fail on TS sources. These keys are a
 * storage contract, so the server keeps its own plain-ESM copy of them.
 */
export const ANSWERS_PREFIX = "answers:";
export const BACK_TEXT_SUFFIX = "#back";
export const NOTES_TEXT_SUFFIX = "#notes";

/** Longest suffix first, the same order the model registry uses. */
export const EXTRA_TEXT_SUFFIXES = [NOTES_TEXT_SUFFIX, BACK_TEXT_SUFFIX];

export function answersKey(frameId) {
  return `${ANSWERS_PREFIX}${frameId}`;
}

export function backTextKey(widgetId) {
  return `${widgetId}${BACK_TEXT_SUFFIX}`;
}

export function notesTextKey(widgetId) {
  return `${widgetId}${NOTES_TEXT_SUFFIX}`;
}

/** The widget id behind a `texts` key, or null for a malformed key. */
export function widgetIdOfTextKey(key) {
  if (!key) return null;
  for (const suffix of EXTRA_TEXT_SUFFIXES) {
    if (!key.endsWith(suffix)) continue;
    const widgetId = key.slice(0, -suffix.length);
    return widgetId && !widgetId.includes("#") ? widgetId : null;
  }
  return key.includes("#") ? null : key;
}
