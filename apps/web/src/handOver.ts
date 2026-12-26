/** What a handler reads from a pointer event; `clientX` and the rest are not own properties. */
const copyOf = (type: string, event: PointerEvent) => new PointerEvent(type, {
  pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
  bubbles: true, cancelable: true, composed: true,
  clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY,
  button: event.button, buttons: event.buttons, pressure: event.pressure,
  shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
});

const FOLLOWING = ["pointermove", "pointerup", "pointercancel"] as const;

/**
 * Give a press to the element it was meant for, with everything that follows it (ADR-365).
 *
 * The browser has already chosen the topmost element, and only the press itself tells which
 * pointer it is. The new owner gets an ordinary `pointerdown` and captures the pointer; until
 * the capture works the rest of the gesture is passed on by hand.
 */
export function handOver(press: PointerEvent, to: Element): void {
  const id = press.pointerId;
  const stop = () => FOLLOWING.forEach((type) => window.removeEventListener(type, follow, true));
  const follow = (event: PointerEvent) => {
    if (event.pointerId !== id) return;
    if (event.type !== "pointermove") stop();
    if (event.target === to) return;
    event.stopPropagation();
    to.dispatchEvent(copyOf(event.type, event));
  };
  FOLLOWING.forEach((type) => window.addEventListener(type, follow, true));
  to.dispatchEvent(copyOf("pointerdown", press));
  try {
    to.setPointerCapture(id);
  } catch {
    /* no active pointer (automation) */
  }
}
