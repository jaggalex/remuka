/**
 * The step a deck show moves to (ADR-337, BUILD-BRIEF §12.3).
 *
 * A deck show ends on its last step and one step before the first: “Next” at the end and
 * “Previous” at the start are no-ops, so a show never wraps. A quiz keeps the old
 * wraparound (ADR-326), and table cells are ordinary steps, so they still advance inside
 * one slide. `null` means "do nothing".
 */
export function movedStepIndex(
  index: number,
  direction: 1 | -1,
  total: number,
  wrap: boolean,
): number | null {
  if (total <= 0 || index < 0 || index >= total) return null;
  if (wrap) return (index + direction + total) % total;
  const next = index + direction;
  return next >= 0 && next < total ? next : null;
}
