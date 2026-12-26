import { useCallback, useLayoutEffect, useRef, type RefCallback } from "react";
import { BAR_GAP } from "../canvasGeometry";
import { areaAt, type ScreenArea } from "../selection-ui/placement";
import { useCoarsePointer } from "../useCoarsePointer";

/** What a bar speaks about, on the canvas: it must stay in sight and under the finger. */
export interface BarSubject {
  object: ScreenArea;
  /** Its corners, rotation handle and «+». */
  controls: readonly ScreenArea[];
}

export interface BarPlacement {
  left: number;
  top: number;
  /** Absent while the text is written: then the camera places the object, not the bar. */
  about?: BarSubject;
}

/** Air between a bar and the edge of the canvas. */
const EDGE = 8;

/**
 * Another top for a bar that lies on its own object, or null when it may stay (ADR-365 §7).
 *
 * `bar` is the painted box: the words of a language and the width of a phone decide how many
 * rows it takes, so no constant knows its height. Over the object first, then under it; clear
 * of the controls when that fits, of the object alone when it does not. An object with no room
 * on either side keeps the bar where it was.
 */
export function clearOfObject(
  bar: ScreenArea,
  { object, controls }: BarSubject,
  height: number,
): number | null {
  const beside = (area: ScreenArea) => area.right > bar.left && area.left < bar.right;
  if (!beside(object) || object.bottom <= bar.top || object.top >= bar.bottom) return null;
  const tall = bar.bottom - bar.top;
  const near = controls.filter(beside);
  const top = Math.min(object.top, ...near.map((area) => area.top));
  const bottom = Math.max(object.bottom, ...near.map((area) => area.bottom));
  return [top - BAR_GAP - tall, bottom + BAR_GAP, object.top - BAR_GAP - tall, object.bottom + BAR_GAP]
    .find((at) => at >= EDGE && at + tall <= height - EDGE) ?? null;
}

/**
 * Measures the bar where the stylesheet put it, keeps it on the canvas and moves it off its
 * object.
 *
 * Only for a finger: with a mouse the bars keep the places they have. A sheet stands on the
 * bottom edge, so its one other place is the top.
 */
export function useClearOfObject(about: BarSubject | undefined, sheet = false): RefCallback<HTMLElement> {
  const finger = useCoarsePointer();
  const element = useRef<HTMLElement | null>(null);
  const place = useRef(() => {});
  place.current = () => {
    const bar = element.current;
    const canvas = bar?.closest(".canvas-wrap")?.getBoundingClientRect();
    if (!bar || !canvas) return;
    // The stylesheet's own place first: it differs by screen and by kind of bar.
    bar.style.top = "";
    bar.style.left = "";
    delete bar.dataset.raised;
    if (!finger) return;
    let box = bar.getBoundingClientRect();
    if (!sheet && box.right > canvas.right - EDGE) {
      // The edge has squeezed the bar: only away from it does it have its own width.
      bar.style.left = `${EDGE}px`;
      box = bar.getBoundingClientRect();
      bar.style.left = `${Math.max(EDGE, canvas.width - EDGE - box.width)}px`;
      box = bar.getBoundingClientRect();
    }
    if (!about) return;
    const area = areaAt(box.left - canvas.left, box.top - canvas.top, box.width, box.height);
    if (sheet) {
      if (clearOfObject(area, about, Infinity) === null || about.object.top < EDGE + box.height) return;
      bar.dataset.raised = "";
      // A sheet that stands on the window counts from the window, not from the canvas.
      bar.style.top = `${EDGE + (bar.offsetParent ? 0 : canvas.top)}px`;
      return;
    }
    const top = clearOfObject(area, about, canvas.height);
    if (top !== null) bar.style.top = `${top}px`;
  };

  // Every render brings a new place from the camera, and the words may have changed.
  useLayoutEffect(() => place.current());

  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    element.current = node;
    if (!node) return;
    observer.current = new ResizeObserver(() => place.current());
    observer.current.observe(node);
  }, []);
}
