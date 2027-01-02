import { useSyncExternalStore } from "react";
import type { Camera } from "@remo/canvas";

/**
 * The camera lives outside React (review P6).
 *
 * Panning used to call `setCamera` in `BoardApp`, so every pointer move re-rendered the
 * whole board tree — forty-four hooks and every panel — to move a canvas transform. The
 * store is the source of truth now: the canvas subscribes and repaints, the rest of the
 * app reads `cameraStore.get()` when an action actually needs the viewport (a new note,
 * a timer, a vote chip). `useCamera()` is for components that must follow every frame;
 * do not call it in `BoardApp`, or the render is back.
 */
const INITIAL: Camera = { x: 0, y: 0, zoom: 0.4 };

/**
 * Who moved the camera. `follow` must not pause the mirror; `fit` (a full-screen fit or
 * an imported board) is a local move from the follower's point of view. `jump` goes to
 * something a person asked to see: an object, a slide, the objects of a vote.
 */
export type CameraSource = "local" | "follow" | "fit" | "tour" | "jump";

class CameraStore {
  private value: Camera = INITIAL;
  private beforeTour: Camera | null = null;
  private aimed = false;
  private listeners = new Set<(source: CameraSource) => void>();

  get = (): Camera => this.value;

  // Awareness may reconnect or finish a pending broadcast during the tour.
  // It must always expose the last room camera, even while the canvas is moving.
  shared = (): Camera => this.beforeTour ?? this.value;

  /**
   * Somebody has been taken to a place on purpose since the page opened. The automatic fit of
   * a room that arrives later must not take the view away from it (ADR-380).
   */
  isAimed = (): boolean => this.aimed;

  beginTour = (): (() => void) => {
    const previous = this.value;
    this.beforeTour = previous;
    for (const listener of this.listeners) listener("tour");
    return () => {
      this.beforeTour = null;
      this.set(previous, "tour");
    };
  };

  set = (next: Camera, source: CameraSource = "local"): void => {
    if (this.beforeTour && (source === "follow" || source === "fit")) return;
    // Before the comparison: a place that is already on the screen has been asked for as well.
    if (source === "jump" || source === "follow" || source === "fit") this.aimed = true;
    if (
      next.x === this.value.x &&
      next.y === this.value.y &&
      next.zoom === this.value.zoom
    ) {
      return;
    }
    this.value = next;
    for (const listener of this.listeners) listener(this.beforeTour ? "tour" : source);
  };

  update = (change: (camera: Camera) => Camera, source: CameraSource = "local"): void => {
    this.set(change(this.value), source);
  };

  subscribe = (listener: (source: CameraSource) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export const cameraStore = new CameraStore();

/** Subscribe to every camera change. Canvas-only: it re-renders its caller. */
export function useCamera(): Camera {
  return useSyncExternalStore(
    (listener) => cameraStore.subscribe(() => listener()),
    cameraStore.get,
    cameraStore.get,
  );
}
