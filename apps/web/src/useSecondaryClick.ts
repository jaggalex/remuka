import { useEffect, useRef } from "react";

/** Travel that turns a press into a pan, in screen pixels. */
export const PAN_SLOP = 4;

/**
 * Tell a right click from a right-button pan (ADR-359).
 *
 * The right button both opens the menu and pans the board. `contextmenu` arrives on the
 * press in macOS and Linux and on the release in Windows, so neither moment alone says
 * which it was. The returned gate runs its action at the release of a press that did not
 * travel, and never for one that did. A menu asked for without a right press — the
 * keyboard's menu key, Control-click, a long touch — opens at once.
 */
export function useSecondaryClick(): (open: () => void) => void {
  const press = useRef<{ x: number; y: number; moved: boolean; held: boolean; open?: () => void } | null>(null);

  useEffect(() => {
    const down = (event: PointerEvent) => {
      press.current = event.button === 2
        ? { x: event.clientX, y: event.clientY, moved: false, held: true }
        : null;
    };
    const move = (event: PointerEvent) => {
      const now = press.current;
      if (now?.held && Math.hypot(event.clientX - now.x, event.clientY - now.y) > PAN_SLOP) now.moved = true;
    };
    const release = (event: PointerEvent) => {
      const now = press.current;
      if (!now) return;
      now.held = false;
      if (now.open && !now.moved && event.type === "pointerup") now.open();
      // Windows sends `contextmenu` right after the release; past that the press is over
      // and must not answer for a menu asked for from the keyboard.
      window.setTimeout(() => { if (press.current === now) press.current = null; }, now.open ? 0 : 100);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, []);

  return useRef((open: () => void) => {
    const now = press.current;
    if (!now) open();
    else if (now.held) now.open = open;
    else if (!now.moved) open();
  }).current;
}
