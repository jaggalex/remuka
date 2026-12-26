const CONTROL = "button, a[href], summary, select, input, [role=\"button\"], [role^=\"menuitem\"]";

/**
 * Drops the click of a tap on the canvas when it lands on a control that was not there.
 *
 * A tap creates or selects an object on `pointerup`, and its bar and «+» may appear right
 * under the finger. The browser aims the click of that same tap anew, some 30 ms later, and
 * would press them. A control beside the finger is left alone: browsers aim a near miss at it
 * on purpose. A mouse never does this: its click belongs to where the button went down.
 * Nor does a key: a click without a press has `detail` 0 and always goes through.
 */
export function watchStrayClicks(): () => void {
  let start: { x: number; y: number } | null = null;
  const down = (event: PointerEvent) => {
    const target = event.target as Element | null;
    const bare = event.pointerType !== "mouse" && target?.closest?.(".layer") && !target.closest(CONTROL);
    start = bare ? { x: event.clientX, y: event.clientY } : null;
  };
  const drop = (event: MouseEvent) => {
    if (event.type === "click" && !event.detail) return;
    const control = start && (event.target as Element | null)?.closest?.(CONTROL);
    if (!start || !control) return;
    const box = control.getBoundingClientRect();
    if (start.x < box.left || start.x > box.right || start.y < box.top || start.y > box.bottom) return;
    // Without its `mousedown` the control does not take the focus either.
    event.preventDefault();
    event.stopPropagation();
  };
  const presses = ["mousedown", "mouseup", "click"] as const;
  window.addEventListener("pointerdown", down, true);
  for (const press of presses) window.addEventListener(press, drop, true);
  return () => {
    window.removeEventListener("pointerdown", down, true);
    for (const press of presses) window.removeEventListener(press, drop, true);
  };
}
