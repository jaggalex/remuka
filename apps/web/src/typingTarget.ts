/**
 * Whether a key belongs to the text a person is writing.
 *
 * `isContentEditable` alone is not enough: Escape closes the editor, React takes it off the
 * page, and the same event then reaches the window with a detached node. WebKit answers
 * `false` for such a node (Chromium answers `true`), and the room took the Escape as its
 * own and cleared the selection. The attribute stays on the node, so it is read as well.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return true;
  const host = target.closest("[contenteditable]");
  return host !== null && host.getAttribute("contenteditable") !== "false";
}
