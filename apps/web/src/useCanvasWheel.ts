import { useEffect, useRef, type RefObject } from "react";
import { zoomAt, type Camera } from "@remo/canvas";
import { pageEnlarged } from "./pageZoom";
import { SAFARI_GESTURES as GESTURES, trackSafariPinch } from "./safariPinch";

/**
 * Wheel and pinch are handled by a native listener, not by React's `onWheel`.
 *
 * React registers `wheel` as passive, so `preventDefault()` inside an `onWheel`
 * handler is ignored and the browser is free to zoom the page instead. That is the
 * instability the owner saw: after the page itself is zoomed, the canvas no longer
 * matches pointer coordinates and the board seems to stop responding. Only a
 * `passive: false` listener can claim the gesture.
 *
 *  - two-finger scroll pans the board (a plain wheel), as in the source product;
 *  - a pinch (reported as `ctrlKey` + wheel, in Safari as `gesture*` events) or ⌘/Ctrl +
 *    scroll zooms around the pointer. Fingers on the glass are `useTouchPinch`.
 */
export function useCanvasWheel(
  overlayRef: RefObject<HTMLCanvasElement | null>,
  camera: Camera,
  setCamera: (camera: Camera) => void,
): void {
  // Latest camera, so the native listeners stay registered for the life of the canvas
  // instead of being torn down on every pan. `setCamera` is the store's stable setter.
  const cameraRef = useRef(camera);
  useEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  useEffect(() => {
    const canvas = overlayRef.current;
    if (!canvas) return;

    const zoomAround = (at: { clientX: number; clientY: number }, factor: number) => {
      const rect = canvas.getBoundingClientRect();
      const next = zoomAt(
        cameraRef.current,
        { x: 0, y: 0, width: rect.width, height: rect.height },
        { x: at.clientX - rect.left, y: at.clientY - rect.top },
        factor,
      );
      cameraRef.current = next;
      setCamera(next);
    };

    const isOverCanvas = (at: { clientX: number; clientY: number }) => {
      const rect = canvas.getBoundingClientRect();
      return at.clientX >= rect.left && at.clientX <= rect.right &&
        at.clientY >= rect.top && at.clientY <= rect.bottom;
    };

    const pinch = trackSafariPinch((event, factor) => {
      if (isOverCanvas(event)) zoomAround(event, factor);
    });

    const onWheelNative = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey && pinch.active()) return;
      const rect = canvas.getBoundingClientRect();
      const current = cameraRef.current;
      // Firefox reports line-based deltas; normalise everything to pixels.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;

      // Advance the ref before React re-renders: trackpad momentum sends events
      // faster than a commit, and reading the stale camera would drop deltas.
      if (!(event.ctrlKey || event.metaKey)) {
        const next = {
          ...current,
          x: current.x + dx / current.zoom,
          y: current.y + dy / current.zoom,
        };
        cameraRef.current = next;
        setCamera(next);
        return;
      }

      // A pinch arrives as many small deltas, Ctrl+wheel as one large one. Clamping
      // the factor keeps both usable without a visible jump.
      zoomAround(event, Math.min(1.25, Math.max(0.8, Math.exp(-dy * 0.005))));
    };

    // Refusing the event keeps the page still wherever the pinch is; over the canvas area
    // it zooms the board. An enlarged page keeps its pinch, which is the way back.
    const onGesture = (event: Event) => {
      if (pageEnlarged()) return;
      event.preventDefault();
      pinch.handle(event);
    };
    const onGestureElsewhere = (event: Event) => {
      if (event.target !== canvas) onGesture(event);
    };

    // A pinch that starts over something lying on the canvas (a vote counter, a pin, a
    // bar, the zoom panel) or over the header never reaches the canvas, and the browser
    // magnified the whole page: the panels left the screen and only a reload brought
    // them back. Over the canvas area it zooms the board; anywhere else it is refused.
    // A plain scroll still scrolls the panel under the pointer.
    const onPinchElsewhere = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest(".kanban-column-menu") &&
          canvas.parentElement?.contains(event.target)) {
        onWheelNative(event);
        return;
      }
      if (!event.ctrlKey || event.target === canvas) return;
      if (isOverCanvas(event)) onWheelNative(event);
      else event.preventDefault();
    };

    canvas.addEventListener("wheel", onWheelNative, { passive: false });
    document.addEventListener("wheel", onPinchElsewhere, { passive: false });
    for (const type of GESTURES) {
      canvas.addEventListener(type, onGesture);
      document.addEventListener(type, onGestureElsewhere);
    }
    return () => {
      canvas.removeEventListener("wheel", onWheelNative);
      document.removeEventListener("wheel", onPinchElsewhere);
      for (const type of GESTURES) {
        canvas.removeEventListener(type, onGesture);
        document.removeEventListener(type, onGestureElsewhere);
      }
      pinch.dispose();
    };
    // Both are stable (a ref and the store setter), so the listeners register once.
  }, [overlayRef, setCamera]);
}
