import { useRef } from "react";
import { handOver } from "../handOver";
import { TOUCH_SLOP } from "../touchPress";

/**
 * A press on the number of a counter (ADR-366 §5).
 *
 * The number covers most of a small object, so a drag that starts on it is meant for the
 * canvas: it goes there from its first point, and gives no vote. Neither does a finger that
 * became a part of a pinch, whose first touch is taken away with `pointercancel` (ADR-360).
 */
export function useNumberPress(onPress: () => void) {
  const press = useRef<{ event: PointerEvent; dropped: boolean } | null>(null);
  return {
    onPointerDown: (event: React.PointerEvent) => {
      press.current = event.button === 0 ? { event: event.nativeEvent, dropped: false } : null;
    },
    onPointerMove: (event: React.PointerEvent) => {
      const from = press.current;
      if (!from || from.dropped || from.event.pointerId !== event.pointerId || !event.buttons) return;
      if (Math.hypot(event.clientX - from.event.clientX, event.clientY - from.event.clientY) <= TOUCH_SLOP) return;
      from.dropped = true;
      const canvas = event.currentTarget.closest(".canvas-wrap")?.querySelector("canvas.layer.overlay");
      if (canvas) handOver(from.event, canvas);
    },
    onPointerCancel: () => {
      if (press.current) press.current.dropped = true;
    },
    onClick: (event: React.MouseEvent) => {
      // A click from the keyboard has no press behind it.
      if (event.detail && press.current?.dropped) return;
      onPress();
    },
  };
}
