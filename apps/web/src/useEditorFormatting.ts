import { useCallback } from "react";
import type { TextMarks } from "@remo/model";
import { toggleMark } from "./richText";
import { dispatchClearFormatting } from "./textFormatEvents";

/**
 * The object bar's two editor-only actions: a mark on the selection and a clear.
 *
 * The editor owns the document half — it commits the whole delta — so these only
 * dispatch the DOM events the editor listens for. Kept out of `BoardCanvas` to leave
 * the gesture and paint composition room to grow.
 */
export function useEditorFormatting() {
  const formatSelection = useCallback((mark: keyof TextMarks) => {
    toggleMark(mark);
    const node = document.querySelector<HTMLElement>(".inline-editor");
    if (node) node.dispatchEvent(new Event("input", { bubbles: true }));
  }, []);

  const clearSelection = useCallback(() => {
    // The editor owns both halves and commits them together: one undo step (§5.3, §6).
    const node = document.querySelector<HTMLElement>(".inline-editor");
    if (node) dispatchClearFormatting(node);
  }, []);

  return { formatSelection, clearSelection };
}
