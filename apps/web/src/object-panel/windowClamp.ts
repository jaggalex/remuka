import { useLayoutEffect, type RefObject } from "react";
import { clampPosition } from "../selection-ui/placement";

/**
 * Where a panel window may sit, and where it ends up (ADR-129).
 *
 * A bar's popover is absolutely positioned inside the bar, so its place is a function of
 * the object's box, the camera and the anchor — none of which know about the rail, the
 * inspector or the viewport edges. This module answers one question for every window:
 * given its measured rectangle and the strip it may occupy, how far must it move and how
 * tall may it be? The numbers are pure, so the rule is tested without a browser.
 */

/** A measured rectangle, in viewport coordinates. */
export interface WindowRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The strip a window may occupy, in viewport coordinates. */
export interface WindowBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface WindowPlacement {
  /** Horizontal shift, in pixels; 0 when the window already fits. */
  dx: number;
  /** Vertical shift; up when the window would run past the bottom edge. */
  dy: number;
  /** Set only when the window is taller than the strip: the rest scrolls. */
  maxHeight: number | null;
}

/** Air between a window and every edge it is pushed away from. */
export const WINDOW_EDGE = 8;
/** The rail's own offset from the left edge (ADR-119, Р3). */
export const RAIL_GAP = 12;

/**
 * Move a window into the strip.
 *
 * Horizontally the window is pushed right off the rail and left off the inspector; it is
 * never narrowed, because a window narrower than its content is unreadable. One wider than
 * the strip covers the rail rather than leave the screen (ADR-359). Vertically it
 * follows the bar: down when there is room, up when there is not, and when neither fits
 * it is pinned to the top of the strip and scrolls inside itself.
 */
export function placeWindow(rect: WindowRect, bounds: WindowBounds): WindowPlacement {
  const wide = rect.width > bounds.right - bounds.left;
  const left = wide ? Math.max(WINDOW_EDGE, bounds.right - rect.width) : bounds.left;
  const available = Math.max(0, bounds.bottom - bounds.top);
  const height = Math.min(rect.height, available);

  return {
    dx: Math.round(clampPosition(rect.left, rect.width, left, bounds.right) - rect.left),
    dy: Math.round(clampPosition(rect.top, height, bounds.top, bounds.bottom) - rect.top),
    maxHeight: rect.height > available ? Math.round(available) : null,
  };
}

function token(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return Number.parseFloat(raw) || fallback;
}

/**
 * The strip a panel window may occupy right now.
 *
 * The left reserve is the rail: its token width plus the offset it floats at. The right
 * reserve is the inspector, measured from the element and only while it is painted — a
 * closed inspector must not keep its width as a margin, and the number is never guessed
 * (the panel was 264 px when ADR-127 was written and the store is not the place for it).
 * An inspector as wide as the screen is reserved below instead. The top reserve is the
 * header, so a window pushed up never hides under it.
 */
export function panelWindowBounds(viewport: { width: number; height: number }): WindowBounds {
  const rail = token("--toolbar-width", 48) + RAIL_GAP;
  const top = token("--topbar-height", 52) + WINDOW_EDGE;

  let right = viewport.width - WINDOW_EDGE;
  let bottom = viewport.height - WINDOW_EDGE;
  if (typeof document !== "undefined") {
    const inspector = document.querySelector<HTMLElement>(".inspector");
    // `display: none` (the folded inspector) has no client rects, so it reserves nothing.
    if (inspector && inspector.getClientRects().length > 0) {
      const box = inspector.getBoundingClientRect();
      // On a narrow screen the inspector is the lower half of the room (ADR-366 §3).
      if (box.left <= WINDOW_EDGE) bottom = Math.min(bottom, box.top - WINDOW_EDGE);
      else right = Math.min(right, box.left - WINDOW_EDGE);
    }
  }

  return {
    left: rail,
    top,
    right: Math.max(rail + 1, right),
    bottom: Math.max(top + 1, bottom),
  };
}

/**
 * The room of a flyout of the rail: the window under the header. While a selection bar runs
 * across the same place, the flyout takes the row below it, so both stay usable.
 */
export function railFlyoutBounds(
  viewport: { width: number; height: number },
  rect: WindowRect,
): WindowBounds {
  const bottom = viewport.height - WINDOW_EDGE;
  let top = token("--topbar-height", 52) + WINDOW_EDGE;
  const bar = document.querySelector(".canvas-wrap .sticky-bar")?.getBoundingClientRect();
  const covered = bar && bar.left < rect.left + rect.width && bar.right > rect.left &&
    bar.top < rect.top + rect.height && bar.bottom > rect.top;
  if (covered && bottom - bar.bottom - WINDOW_EDGE >= bar.height * 3) top = bar.bottom + WINDOW_EDGE;
  return { left: Math.min(rect.left, viewport.width - WINDOW_EDGE), top, right: viewport.width - WINDOW_EDGE, bottom };
}

/** The room a header menu has: the whole window below the line it hangs from. */
export function headerMenuBounds(
  viewport: { width: number; height: number },
  rect: WindowRect,
): WindowBounds {
  return {
    left: WINDOW_EDGE,
    top: rect.top,
    right: viewport.width - WINDOW_EDGE,
    bottom: viewport.height - WINDOW_EDGE,
  };
}

/**
 * Keep one window inside its bounds.
 *
 * CSS places the window; this hook moves it with `translate` (never `transform`, which the
 * centred alignment popover already uses) and caps its height. Applied after every render
 * and on resize or content change, because a window grows when a label appears in it.
 */
export function useSurfaceClamp(
  find: () => HTMLElement | null,
  boundsOf: (viewport: { width: number; height: number }, rect: WindowRect) => WindowBounds,
) {
  useLayoutEffect(() => {
    const element = find();
    if (!element) return;

    const apply = () => {
      // Measure the window as CSS placed it, not as a previous pass moved it.
      const scrolled = element.scrollTop;
      element.style.translate = "";
      element.style.maxHeight = "";
      element.style.overflowY = "";
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const placement = placeWindow(
        rect,
        boundsOf({ width: window.innerWidth, height: window.innerHeight }, rect),
      );
      if (placement.dx || placement.dy) {
        element.style.translate = `${placement.dx}px ${placement.dy}px`;
      }
      if (placement.maxHeight != null) {
        element.style.maxHeight = `${placement.maxHeight}px`;
        element.style.overflowY = "auto";
      }
      // Without its cap the window is not scrolled, so the measurement lost the place.
      element.scrollTop = scrolled;
    };

    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    window.addEventListener("resize", apply);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", apply);
    };
  });
}

/**
 * The clamp of a bar's window: attach the returned host to a `display: contents` wrapper
 * around the design-system `Popover` or `Menu` (ADR-129).
 */
export function useWindowClamp(ref: RefObject<HTMLElement | null>) {
  useSurfaceClamp(
    () => (ref.current?.firstElementChild as HTMLElement | null | undefined) ?? ref.current,
    panelWindowBounds,
  );
}
