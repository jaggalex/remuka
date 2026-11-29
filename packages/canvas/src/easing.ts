/**
 * Cubic Bézier timing, one implementation for every piece of canvas motion.
 *
 * CSS expresses a timing function as `cubic-bezier(x1, y1, x2, y2)`: the curve is
 * parameterised by a control point per axis, and the caller asks for the value at a
 * point in time. Solving the x axis is the same bisection for the hover spring and for
 * the flip, so both read it here instead of each carrying its own copy.
 */

/** A CSS `cubic-bezier(x1, y1, x2, y2)` control pair, with the fixed 0→1 endpoints. */
export type Bezier = readonly [number, number, number, number];

/** One axis of a cubic Bézier with fixed endpoints 0 and 1. */
export function cubicBezier(t: number, p1: number, p2: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

/**
 * The curve's value at `x` (time progress), 0…1.
 *
 * 20 bisection steps leave the parameter well under a pixel of a 220 ms curve, and this
 * runs once per animating object per frame, so the loop is deliberately cheap.
 */
export function easeCubic(x: number, curve: Bezier): number {
  const at = Math.min(1, Math.max(0, x));
  if (at === 0 || at === 1) return at;
  const [x1, y1, x2, y2] = curve;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (cubicBezier(mid, x1, x2) < at) low = mid;
    else high = mid;
  }
  return cubicBezier((low + high) / 2, y1, y2);
}

/**
 * The time progress that reaches `y` on the curve: the inverse of `easeCubic`.
 *
 * A reversed flip restarts from the sheet angle it is already at, so the clock needs the
 * point on the curve that matches the current scale, not a fresh 0.
 */
export function inverseEaseCubic(y: number, curve: Bezier): number {
  const at = Math.min(1, Math.max(0, y));
  if (at === 0 || at === 1) return at;
  const [x1, y1, x2, y2] = curve;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (cubicBezier(mid, y1, y2) < at) low = mid;
    else high = mid;
  }
  return cubicBezier((low + high) / 2, x1, x2);
}
