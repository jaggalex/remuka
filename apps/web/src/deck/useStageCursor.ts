import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Rect } from "@remo/model";
import { stageScreenToWorld } from "./stageGeometry";

/**
 * The presenter's pointer on the clean stage (ADR-337 §12).
 *
 * The pointer is published in the current step's world coordinates, not in screen
 * pixels: the audience maps that point through its own card, so a different screen size
 * still shows the same spot on the slide. Only the presenting client publishes; the
 * audience reads the peer from presence and draws it.
 *
 * The dot must not outlive the gesture: it is cleared when the show stops, the stage
 * unmounts, the pointer leaves the slide, the tab is hidden or the window loses focus.
 * The presenter keeps their native pointer; this hook only writes awareness.
 */
export function useStageCursor({
  active,
  box,
  dest,
  onCursor,
}: {
  /** Only the presenter publishes; an audience must never overwrite the peer's cursor. */
  active: boolean;
  /** The world rectangle the current step paints. */
  box: Rect;
  /** The screen rectangle that picture fills on the stage. */
  dest: Rect;
  onCursor: ((cursor: { x: number; y: number } | null) => void) | undefined;
}): {
  onPointerMove: (event: { clientX: number; clientY: number }) => void;
  onPointerLeave: () => void;
} {
  // A connection can arrive after the stage; the ref keeps the effect from resubscribing
  // and clearing the dot on every render.
  const callback = useRef(onCursor);
  useEffect(() => {
    callback.current = onCursor;
  }, [onCursor]);

  const frame = useMemo(() => ({ box, dest }), [box, dest]);
  /** The last point sent, so a stream of pointer moves does not spam awareness. */
  const sent = useRef<string | null>(null);

  const publish = useCallback((point: { x: number; y: number } | null) => {
    const key = point ? `${point.x},${point.y}` : "";
    if (sent.current === key) return;
    sent.current = key;
    callback.current?.(point);
  }, []);

  const onPointerMove = useCallback(
    (event: { clientX: number; clientY: number }) => {
      if (!active) return;
      publish(stageScreenToWorld({ x: event.clientX, y: event.clientY }, frame));
    },
    [active, frame, publish],
  );

  const onPointerLeave = useCallback(() => {
    if (!active) return;
    publish(null);
  }, [active, publish]);

  useEffect(() => {
    if (!active) return;
    const clear = () => {
      sent.current = null;
      callback.current?.(null);
    };
    // A new stage starts with no reported pointer, even if the board had one before.
    clear();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") clear();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", clear);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", clear);
      clear();
    };
  }, [active]);

  return { onPointerMove, onPointerLeave };
}
