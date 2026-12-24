import { useEffect } from "react";

/** Rounding of `visualViewport.scale` around "not enlarged". */
const ENLARGED = 1.01;

/**
 * The browser's own magnifier is on: the page was enlarged before the room was opened, or
 * iOS enlarged it to show a small text field.
 */
export const pageEnlarged = () => (window.visualViewport?.scale ?? 1) > ENLARGED;

/**
 * Inside a room two fingers belong to the board, not to the page (ADR-360).
 *
 * A page enlarged over the header or a menu takes the panels off the screen. `touch-action`
 * on the root refuses that and keeps one-finger scrolling (`workspace.css`). The zoom of the
 * browser and of the system, the text size and the keyboard are not touched. While the page
 * is already enlarged the lock is off, because the same two fingers are the way back.
 */
export function usePageZoomLock(): void {
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.setAttribute("data-room-touch", pageEnlarged() ? "page" : "board");
    sync();
    window.visualViewport?.addEventListener("resize", sync);
    return () => {
      window.visualViewport?.removeEventListener("resize", sync);
      root.removeAttribute("data-room-touch");
    };
  }, []);
}
