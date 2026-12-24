import { useEffect, useRef, type RefObject } from "react";
import type { Vec2 } from "@remo/model";
import { touchSpan, type TouchSpan } from "./touchPoints";

/** Surfaces that lie inside the board in the DOM but are not the board (ADR-360). */
const OTHER_SURFACE = "dialog, [aria-modal='true'], [data-deck-stage]";

/**
 * Two fingers on a surface, and one pointer at a time for everything else (ADR-360).
 *
 * The first finger belongs to whatever it touched: an object, a tool, a handle, a scrolling
 * panel. The second one turns the touch into a camera gesture. What the first began is
 * cancelled with the event the system itself uses for that, `pointercancel`, so every
 * handler drops its draft the way it already does; from then on neither finger reaches the
 * content until it is lifted. The finger that stays after a pinch keeps sliding the view.
 *
 * A pen or a mouse outranks touch: a palm resting on the board neither draws nor zooms.
 *
 * The listeners are on the window in the capture phase and stop only the way down to the
 * target, so other window listeners — menus that close on a press (`useDismiss`) — still
 * see every finger.
 */
export function useTouchPinch(
  surfaceRef: RefObject<HTMLElement | null>,
  onStep: (before: TouchSpan, after: TouchSpan) => void,
  active = true,
): void {
  const step = useRef(onStep);
  step.current = onStep;

  useEffect(() => {
    if (!active) return;
    const fingers = new Map<number, Vec2 & { target: Element }>();
    /** Fingers whose events the content must not see until they are lifted. */
    const muted = new Set<number>();
    let pinching = false;
    let precise: number | null = null;
    let cancelling = false;

    const owns = (target: EventTarget | null): target is Element => {
      const surface = surfaceRef.current;
      if (!(target instanceof Element) || !surface?.contains(target)) return false;
      const other = target.closest(OTHER_SURFACE);
      return !other || other.contains(surface);
    };

    /** Take the finger away from the content, as the system does when it claims a touch. */
    const takeOver = (id: number) => {
      const finger = fingers.get(id)!;
      if (!muted.has(id)) {
        cancelling = true;
        finger.target.dispatchEvent(new PointerEvent("pointercancel", {
          pointerId: id, pointerType: "touch", bubbles: true, composed: true,
          clientX: finger.x, clientY: finger.y,
        }));
        cancelling = false;
      }
      muted.add(id);
    };

    const down = (event: PointerEvent) => {
      if (!owns(event.target)) return;
      if (event.pointerType !== "touch") {
        for (const id of fingers.keys()) takeOver(id);
        fingers.clear();
        pinching = false;
        precise = event.pointerId;
        return;
      }
      if (precise !== null || fingers.size > 1) {
        muted.add(event.pointerId);
        event.stopPropagation();
        return;
      }
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY, target: event.target });
      if (fingers.size < 2 && !pinching) return;
      pinching = true;
      muted.add(event.pointerId);
      for (const id of fingers.keys()) takeOver(id);
      event.stopPropagation();
    };

    const move = (event: PointerEvent) => {
      // A mouse released outside the window sends no `pointerup` here.
      if (event.pointerId === precise && event.buttons === 0) precise = null;
      if (muted.has(event.pointerId)) event.stopPropagation();
      const finger = fingers.get(event.pointerId);
      if (!finger) return;
      const before = touchSpan(fingers.values())!;
      finger.x = event.clientX;
      finger.y = event.clientY;
      if (pinching) step.current(before, touchSpan(fingers.values())!);
    };

    const lift = (event: PointerEvent) => {
      if (cancelling) return;
      if (event.pointerId === precise) precise = null;
      fingers.delete(event.pointerId);
      if (!fingers.size) pinching = false;
      if (muted.delete(event.pointerId)) event.stopPropagation();
    };

    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", lift, true);
    window.addEventListener("pointercancel", lift, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", lift, true);
      window.removeEventListener("pointercancel", lift, true);
    };
  }, [active, surfaceRef]);
}
