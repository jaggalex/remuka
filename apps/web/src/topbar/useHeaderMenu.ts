import { headerMenuBounds, useSurfaceClamp } from "../object-panel/windowClamp";
import { useDismiss } from "../useDismiss";

const SURFACE = ".topbar .topbar-anchor > :is(.rm-menu, .rm-popover)";

/**
 * What every menu of the header shares (ADR-359): it stays on the screen, scrolls when the
 * screen is shorter than it is, and closes on a press past it. Its trigger is not «past
 * it»: the trigger toggles.
 */
export function useHeaderMenu(open: boolean, onClose: () => void): void {
  useDismiss({
    open,
    inside: (target) => Boolean(target.closest(
      `${SURFACE}, .topbar-templates-anchor, .topbar [aria-haspopup][aria-expanded="true"]`,
    )),
    onClose,
  });
  useSurfaceClamp(
    () => (open ? document.querySelector<HTMLElement>(SURFACE) : null),
    headerMenuBounds,
  );
}
