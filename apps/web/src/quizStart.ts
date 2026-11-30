/**
 * The section bar's «Квиз» request (ADR-326).
 *
 * The bar and the presenter are siblings under the canvas: the section layer owns the
 * button, `usePresentation` owns the awareness state, and neither is the other's parent.
 * A one-event channel keeps the button free of camera and presence plumbing — the same
 * shape as the image viewer's open request.
 */

type Listener = (frameId: string) => void;

const listeners = new Set<Listener>();

/** Ask the presenter to quiz this section. Ignored when nothing listens. */
export function requestQuizStart(frameId: string): void {
  for (const listener of listeners) listener(frameId);
}

/** Subscribe to quiz requests; the presenter mounts once and stays. */
export function onQuizStart(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
