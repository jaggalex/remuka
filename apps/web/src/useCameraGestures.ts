import type { RefObject } from "react";
import type { Camera } from "@remo/canvas";
import { cameraStore } from "./cameraStore";
import { pageEnlarged, usePageZoomLock } from "./pageZoom";
import { cameraStep } from "./touchPoints";
import { useCanvasWheel } from "./useCanvasWheel";
import { useTouchPinch } from "./useTouchPinch";

/** Every way to move the room's camera that is not a drag: wheel, trackpad, two fingers (ADR-360). */
export function useCameraGestures(
  wrapRef: RefObject<HTMLDivElement | null>,
  overlayRef: RefObject<HTMLCanvasElement | null>,
  camera: Camera,
): void {
  useCanvasWheel(overlayRef, camera, cameraStore.set);
  usePageZoomLock();
  useTouchPinch(wrapRef, (before, after) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect && !pageEnlarged()) cameraStore.set(cameraStep(cameraStore.get(), rect, before, after));
  });
}
