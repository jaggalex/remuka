import { useEffect, type MutableRefObject } from "react";
import type { Widget } from "@remo/model";
import { cellsWithMenu } from "./tableCellPoint";

/**
 * Shift+F10 and the Menu key open the selection's menu (ADR-321 §1, T322 C3).
 *
 * The menu opens under the bar's `⋯` when a bar is showing — the same place a click on it
 * would open it — and in the middle of the canvas otherwise (a reader has no bar). The key
 * is left alone while a field, the text editor, a button or another menu has focus, and
 * while a table cell with a menu is selected: those have menus of their own on the same key.
 */
export function useObjectMenuKey({
  selectedIds, widgets, readOnly,
  openRef,
}: {
  selectedIds: readonly string[];
  widgets: readonly Widget[];
  readOnly: boolean;
  /** Opens the selection's menu under a button, or at a client point. */
  openRef: MutableRefObject<(at: HTMLElement | { x: number; y: number }) => void>;
}): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      if (selectedIds.length === 0 || cellsWithMenu(widgets, readOnly)) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
          target.closest('button, a[href], [role="menu"], [role="dialog"], [role="alertdialog"]'))
      ) {
        return;
      }
      event.preventDefault();
      const more = document.querySelector<HTMLElement>("[data-object-menu]");
      if (more) {
        openRef.current(more);
        return;
      }
      const canvas = document.querySelector<HTMLElement>(".layer.overlay");
      const box = (canvas ?? document.body).getBoundingClientRect();
      openRef.current({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedIds, widgets, readOnly, openRef]);
}
