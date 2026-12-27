/**
 * Adding to the selection by a click (ADR-372).
 *
 * Shift, Ctrl and ⌘ say the same: this object joins the chosen ones or leaves them. A press
 * on something that can also be pulled does not know yet which of the two it is, so its
 * answer waits here for the release, and travel past the slop turns it into a plain drag.
 */
export interface TogglePress {
  /** Where the press landed, in screen pixels. */
  x: number;
  y: number;
  /** The selection when the press turns out to be a click. */
  next: string[];
  /** The selection of the drag; null where nothing is pulled, so a click may shake. */
  drag: string[] | null;
}

/** Travel that turns a click into a drag, the same as for a port and a pan. */
const SLOP = 4;

export const addsToSelection = (event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean =>
  event.shiftKey || event.ctrlKey || event.metaKey;

export const isDrag = (press: TogglePress, at: { clientX: number; clientY: number }): boolean =>
  Math.hypot(at.clientX - press.x, at.clientY - press.y) > SLOP;
