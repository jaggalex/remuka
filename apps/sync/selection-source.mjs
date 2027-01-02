export { frameArea, tidyGroups } from "@remo/agent-plan";
export { readingOrder, expandSelection, buildSelectionSource } from "@remo/agent-plan/model-context";

/** The same source as one stored input row: JSON text, never the board itself. */
export function selectionInput(source) {
  return {
    source: "selection",
    name: "selection",
    kind: "text",
    content: JSON.stringify(source),
    bytes: source.counts.chars,
    chars: source.counts.chars,
    truncated: source.truncated === true,
    truncation_code: source.truncationCode ?? null,
  };
}

/** Read a stored selection row back; a broken row is "no selection", not a crash. */
export function readSelectionInput(input) {
  if (!input?.content) return null;
  try {
    const parsed = JSON.parse(input.content);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
