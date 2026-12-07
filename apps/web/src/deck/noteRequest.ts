/**
 * “Заметки” from a sorter card to the inspector (ADR-337, BUILD-BRIEF §10).
 *
 * The deck panel and the inspector are separate surfaces: the panel picks the slide,
 * the inspector owns the notes field. A one-event channel keeps the panel from reaching
 * into the inspector's selection and the inspector from knowing the panel exists.
 */
type Listener = (slideId: string) => void;

const listeners = new Set<Listener>();

/** Ask the room to select a slide and open its Properties section. */
export function requestDeckNotes(slideId: string): void {
  for (const listener of listeners) listener(slideId);
}

export function onDeckNotes(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
