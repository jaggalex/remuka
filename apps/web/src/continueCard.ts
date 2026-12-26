import { areaAt, clampPosition, SCREEN_EDGE, type ScreenArea } from "./selection-ui/placement";

/** Air between the "+" and its card. */
const GAP = 4;

const overlap = (a: ScreenArea, b: ScreenArea) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/**
 * Where the card of an edge "+" goes: beside the button and never over it (ADR-365 §5).
 *
 * A finger that has just armed the "+" is still there, and the button is also the second way
 * to confirm. To the right first, as before; then below, above and to the left. `taken` are
 * the panels that already stand over the board: the side that covers them least wins.
 */
export function continueCardAt(
  plus: ScreenArea,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  taken: readonly ScreenArea[] = [],
): { left: number; top: number } {
  const right = viewport.width - SCREEN_EDGE;
  const bottom = viewport.height - SCREEN_EDGE;
  // A rail along the left edge narrows the room instead of being covered.
  const low = Math.max(SCREEN_EDGE, ...taken
    .filter((area) => area.left < size.width / 2 && area.bottom - area.top > area.right - area.left)
    .map((area) => area.right + GAP));
  const across = clampPosition(plus.left, size.width, low, right);
  const along = clampPosition(plus.top - 4, size.height, SCREEN_EDGE, bottom);
  const places = [
    { left: plus.right + GAP, top: along },
    { left: across, top: plus.bottom + GAP },
    { left: across, top: plus.top - GAP - size.height },
    { left: plus.left - GAP - size.width, top: along },
  ].map((at) => {
    const area = areaAt(at.left, at.top, size.width, size.height);
    const outside = area.left < SCREEN_EDGE || area.right > right || area.top < SCREEN_EDGE || area.bottom > bottom;
    return { at, outside, covered: taken.reduce((sum, other) => sum + overlap(area, other), 0) };
  }).filter((place) => !place.outside);
  const best = places.reduce<(typeof places)[number] | undefined>(
    (chosen, place) => (chosen && chosen.covered <= place.covered ? chosen : place), undefined);
  return best?.at ?? { left: across, top: clampPosition(plus.bottom + GAP, size.height, SCREEN_EDGE, bottom) };
}
