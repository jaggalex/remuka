/** Safari's own pinch events; no other engine sends them and TypeScript does not know them. */
interface GestureEvent extends Event {
  /** Growth since `gesturestart`, not since the previous event. */
  scale: number;
  clientX: number;
  clientY: number;
}

export const SAFARI_GESTURES = ["gesturestart", "gesturechange", "gestureend"] as const;

/**
 * A trackpad pinch in Safari (ADR-360).
 *
 * Chrome and Firefox report it as a wheel with `ctrlKey`, Safari as `gesturestart`,
 * `gesturechange` and `gestureend` with a running scale. iOS sends the same events beside
 * the pointer events of two fingers, and those are already handled by `useTouchPinch`: a
 * gesture whose last pointer was a finger is therefore only refused, never counted twice.
 */
export function trackSafariPinch(onPinch: (event: GestureEvent, factor: number) => void) {
  let scale = 1;
  let active = false;
  let byFinger = false;
  const pointer = (event: PointerEvent) => {
    byFinger = event.pointerType === "touch";
    // The trackpad cannot move the cursor and pinch at once, so a lost end is over by now.
    if (!byFinger) active = false;
  };
  window.addEventListener("pointerdown", pointer, true);
  window.addEventListener("pointermove", pointer, true);
  return {
    /** Between start and end; a `ctrlKey` wheel at that time would be the same pinch again. */
    active: () => active,
    handle: (event: Event) => {
      const next = (event as GestureEvent).scale;
      if (event.type === "gesturestart") {
        active = true;
        scale = next || 1;
        return;
      }
      if (event.type === "gestureend") {
        active = false;
        return;
      }
      if (!active || !(next > 0)) return;
      const factor = next / scale;
      scale = next;
      if (!byFinger) onPinch(event as GestureEvent, factor);
    },
    dispose: () => {
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("pointermove", pointer, true);
    },
  };
}
