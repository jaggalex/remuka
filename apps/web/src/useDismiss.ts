import { useEffect, useRef } from "react";

export interface DismissOptions {
  open: boolean;
  /** Presses inside the surface, or on the button that toggles it, are not dismissals. */
  inside: (target: Element) => boolean;
  onClose: () => void;
  /**
   * The surface stands at a point of something that scrolls — the board, a panel — so it
   * closes when that scrolls or zooms under it. A menu of the fixed header leaves this out.
   */
  onWheel?: boolean;
  /**
   * A tap past the surface only closes it: on the board it does nothing else (ADR-364 §6).
   * A mouse press goes on, as it does on a desktop.
   */
  tapOnlyCloses?: boolean;
  /** Close on Escape wherever focus is; a surface that owns its Escape leaves this out. */
  escape?: boolean;
}

/** Neither this press nor the click it ends with reaches the board; two fingers still do. */
function keepFromBoard(event: PointerEvent): void {
  event.stopPropagation();
  const stop = (click: Event) => {
    click.preventDefault();
    click.stopPropagation();
  };
  const over = () => {
    window.removeEventListener("click", stop, true);
    window.removeEventListener("pointerdown", over, true);
  };
  // The listeners of this very press have been collected already; the next press ends it.
  window.setTimeout(() => window.addEventListener("pointerdown", over, true));
  window.addEventListener("click", stop, true);
}

/**
 * The one way a popup surface goes away without a choice (ADR-359): a press past it, Escape
 * and, for a surface that stands on something that scrolls, a wheel or a pinch.
 *
 * Every listener is on the window and in the capture phase: the canvas cancels its own
 * pointer events and several bars stop theirs, and neither may keep a menu open.
 */
export function useDismiss(options: DismissOptions): void {
  const latest = useRef(options);
  latest.current = options;
  const { open, onWheel, escape } = options;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && latest.current.inside(target)) return;
      if (latest.current.tapOnlyCloses && event instanceof PointerEvent && event.pointerType === "touch"
        && target instanceof Element && target.closest(".canvas-wrap")) keepFromBoard(event);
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
    if (onWheel) {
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
  }, [open, onWheel, escape]);
}
