import { hasBackSide, type Widget } from "@remo/model";

/** The section a quiz started from a menu runs over (ADR-375). */
export interface QuizEntry {
  frameId: string;
  title: string;
}

/**
 * The selected section, or the section of a selected object; otherwise the first section
 * with two-sided notes as a person reads the room. Null when no section has any.
 */
export function quizEntry(widgets: readonly Widget[], selectedIds: readonly string[]): QuizEntry | null {
  const withBacks = new Set(widgets.filter(hasBackSide).map((widget) => widget.parentId));
  const sections = widgets.filter((widget) => widget.type === "frame" && withBacks.has(widget.id));
  if (!sections.length) return null;
  const selected = new Set(selectedIds);
  const near = new Set(widgets.filter((widget) => selected.has(widget.id)).map((widget) => widget.parentId));
  const top = (widget: Widget) => widget.y - widget.height / 2;
  const left = (widget: Widget) => widget.x - widget.width / 2;
  const frame =
    sections.find((section) => selected.has(section.id)) ??
    sections.find((section) => near.has(section.id)) ??
    [...sections].sort((a, b) => top(a) - top(b) || left(a) - left(b))[0]!;
  return { frameId: frame.id, title: frame.title?.trim() ?? "" };
}
