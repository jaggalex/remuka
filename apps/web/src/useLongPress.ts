import { useEffect, type RefObject } from "react";
import { TOUCH_SLOP } from "./touchPress";

/** How long a finger or a pen stays put before it opens a menu, in milliseconds. */
export const HOLD_MS = 500;

/** Places with a long touch of their own: text selection, and surfaces that are not the board. */
const NOT_THE_BOARD =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [aria-modal='true'], [data-deck-stage]";

/**
 * A long touch asks for the menu of what is under it (ADR-364 §1).
 *
 * Android turns a long touch into `contextmenu`; iOS sends nothing. So the board makes the
 * event itself, and the thing under the finger answers the way it answers the right button:
 * there is one menu and one handler. When something did answer, the touch belongs to the
 * menu: its target gets `pointercancel`, a late `contextmenu` of the system is dropped, and
 * lifting the finger is neither a press, which would take the focus from the menu, nor a click.
 */
export function useLongPress(surfaceRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let press: { id: number; x: number; y: number; target: Element; pointerType: string; timer: number } | null = null;
    /** The current touch has opened a menu. */
    let answered = false;
    let asking = false;

    const drop = () => {
      window.clearTimeout(press?.timer);
      press = null;
    };

    const ask = () => {
      if (!press) return;
      const { id, x, y, target, pointerType } = press;
      press = null;
      if (!target.isConnected) return;
      asking = true;
      answered = !target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y,
      }));
      asking = false;
      if (!answered) return;
      target.dispatchEvent(new PointerEvent("pointercancel", {
        pointerId: id, pointerType, bubbles: true, composed: true, clientX: x, clientY: y,
      }));
    };

    const down = (event: PointerEvent) => {
      drop();
      answered = false;
      const target = event.target;
      if (event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
      if (!(target instanceof Element) || !surfaceRef.current?.contains(target)) return;
      const other = target.closest(NOT_THE_BOARD);
      if (other && !other.contains(surfaceRef.current)) return;
      press = {
        id: event.pointerId, x: event.clientX, y: event.clientY, target, pointerType: event.pointerType,
        timer: window.setTimeout(ask, HOLD_MS),
      };
    };
    const move = (event: PointerEvent) => {
      if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > TOUCH_SLOP) drop();
    };
    const systemMenu = (event: Event) => {
      if (asking) return;
      // The system was first: the menu is opening without us.
      if (!answered) return drop();
      event.preventDefault();
      event.stopPropagation();
    };
    const lifted = (event: MouseEvent) => {
      // A click without a pointer comes from the keyboard or from assistive technology.
      if (!answered || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", drop, true);
    window.addEventListener("pointercancel", drop, true);
    window.addEventListener("contextmenu", systemMenu, true);
    window.addEventListener("mousedown", lifted, true);
    window.addEventListener("click", lifted, true);
    return () => {
      drop();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", drop, true);
      window.removeEventListener("contextmenu", systemMenu, true);
      window.removeEventListener("mousedown", lifted, true);
      window.removeEventListener("click", lifted, true);
    };
  }, [surfaceRef]);
}
