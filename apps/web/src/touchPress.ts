import { useEffect, useRef } from "react";
import type { GestureEnv } from "./gestureEnv";
import { notePointer } from "./hitTolerance";
import { multiSelecting } from "./multiSelect";
import { pointerDown } from "./gesturePointerDown";
import { pointerMove } from "./gesturePointerMove";
import { dropWaitingClick, pointerCancel, pointerUp } from "./gesturePointerUp";
import type { Gestures } from "./gestureTypes";

/** How far a finger may shift and still be a tap, in screen pixels. */
export const TOUCH_SLOP = 8;

type Press = React.PointerEvent<HTMLElement>;

/**
 * The gesture machine behind a finger (ADR-360).
 *
 * A mouse press acts at once. A finger that has just landed may be a tap, a drag or the
 * first half of a pinch, and a press already selects, ticks a checkbox or starts an object.
 * So the press waits here until the finger moves or lifts; a second finger or a long touch
 * drops it, and nothing has happened yet.
 */
export function createTouchPress(machine: {
  down: typeof pointerDown;
  move: typeof pointerMove;
  up: typeof pointerUp;
  cancel: typeof pointerCancel;
}) {
  let waiting: Press | null = null;
  /** The selection before a finger lifted an object, for the pinch that takes it back. */
  let selection: readonly string[] | null = null;

  return (env: GestureEnv): Pick<Gestures, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "dropTouch"> & { onEscape: () => void } => ({
    onPointerDown: (event) => {
      notePointer(event.pointerType);
      // While several objects are being chosen, a mouse and a pen are read like a finger too:
      // the same press adds an object or carries the chosen ones (ADR-364 §4).
      waiting = event.pointerType === "touch" || (multiSelecting() && event.button === 0) ? event : null;
      selection = null;
      if (!waiting) machine.down(env, event);
    },
    onPointerMove: (event) => {
      if (waiting) {
        const press = waiting;
        if (event.pointerId !== press.pointerId) return;
        if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) <= TOUCH_SLOP) return;
        waiting = null;
        selection = env.selectedIds;
        machine.down(env, press, "drag");
      }
      machine.move(env, event);
    },
    onPointerUp: () => {
      const press = waiting;
      waiting = null;
      selection = null;
      if (press) machine.down(env, press, "tap");
      machine.up(env);
    },
    onPointerCancel: (event) => {
      waiting = null;
      if (selection) env.onSelect([...selection]);
      selection = null;
      machine.cancel(env, event);
    },
    dropTouch: () => {
      waiting = null;
      // Control-click on a Mac: the press opened a menu, so its release chooses nothing.
      env.togglePressRef.current = null;
    },
    onEscape: () => {
      waiting = null;
      dropWaitingClick(env);
    },
  });
}

export function useTouchPress(env: GestureEnv) {
  const press = useRef<ReturnType<typeof createTouchPress>>(undefined);
  press.current ??= createTouchPress({ down: pointerDown, move: pointerMove, up: pointerUp, cancel: pointerCancel });
  const { onEscape, ...pointer } = press.current(env);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // Before every other listener, so that whatever Escape does next is the last word.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") escape.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return pointer;
}
