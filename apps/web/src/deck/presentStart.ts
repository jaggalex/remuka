/**
 * «Провести» → «Начать презентацию» request (ADR-337 amendment).
 *
 * The run menu and the command palette live in the header, while the awareness state
 * that starts a show lives in `usePresentation` under the canvas. A one-event channel is
 * the same shape as the section bar's quiz request: the menu asks, the presenter
 * subscribes, and neither owns the other's camera or presence plumbing.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Ask the presenter to start from the first slide. Ignored when nothing listens. */
export function requestPresentStart(): void {
  for (const listener of listeners) listener();
}

/** Subscribe to start requests; the presenter mounts once and stays. */
export function onPresentStart(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
