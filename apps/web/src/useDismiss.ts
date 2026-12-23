import { useEffect, useRef } from "react";

export interface DismissOptions {
  open: boolean;
  /** Presses inside the surface, or on the button that toggles it, are not dismissals. */
  inside: (target: Element) => boolean;
  onClose: () => void;
  /**
   * The surface stands at a point of the board, so it closes when the board scrolls or
   * zooms under it. A menu that hangs under a fixed button does not ask for this.
   */
  onBoardMove?: boolean;
  /** Close on Escape wherever focus is; a surface that owns its Escape leaves this out. */
  escape?: boolean;
}

/**
 * The one way a popup surface goes away without a choice (ADR-358): a press past it, Escape
 * and, for a surface at a board point, a scroll or a pinch.
 *
 * Every listener is on the window and in the capture phase: the canvas cancels its own
 * pointer events and several bars stop theirs, and neither may keep a menu open.
 */
export function useDismiss(options: DismissOptions): void {
  const latest = useRef(options);
  latest.current = options;
  const { open, onBoardMove, escape } = options;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && latest.current.inside(target)) return;
      latest.current.onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Escape belongs to the open surface. Without this the board's own listener also ran
      // and dropped the selection the surface was editing.
      event.stopPropagation();
      latest.current.onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    if (onBoardMove) {
      window.addEventListener("wheel", outside, { capture: true, passive: true });
      // Safari reports a trackpad pinch as a gesture, not as a wheel.
      window.addEventListener("gesturestart", outside, true);
    }
    if (escape) window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("gesturestart", outside, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onBoardMove, escape]);
}
