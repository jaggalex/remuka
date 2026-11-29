import type { StickySide } from "@remo/model";
import { easeCubic, inverseEaseCubic, type Bezier } from "./easing";

/**
 * The 220 ms turn of a two-sided note (ADR-320 §4, design Д2).
 *
 * One clock for the whole room: when a section's answers are confirmed shown or hidden,
 * every visible note of that section starts at the same instant, closes to an edge,
 * swaps its text there and opens on the other side. The sheet alone narrows; the
 * selection outline, handles, hit area, size, connections and the camera stay put.
 *
 * Pure: no canvas, no clock, no document. `apps/web/src/flipMotion.ts` owns the clock
 * and decides which notes are already on screen when the command lands.
 */

/** The design's frame numbers: 100 ms close, 120 ms open, 220 ms in all. */
export const FLIP = {
  closeMs: 100,
  openMs: 120,
  totalMs: 220,
  /** The narrow phase: the side changes here. */
  edgeScale: 0.06,
  /** Text is gone by 60 ms and returns in the last 60 ms. */
  textOutMs: 60,
  textInMs: 60,
} as const;

const CLOSE_CURVE: Bezier = [0.4, 0, 1, 1];
const OPEN_CURVE: Bezier = [0.25, 0.1, 0.25, 1];

export interface FlipFrame {
  /** The side whose text the sheet carries at this age. */
  side: StickySide;
  /** Horizontal scale of the sheet body, 1 at rest and `edgeScale` at the swap. */
  scale: number;
  /** Text opacity: 1 at rest, 0 through the narrow phase. */
  textAlpha: number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * The turn at `ageMs`, measured from the confirmed change.
 *
 * `from` and `to` may be the same side: that is a reopened command (a second press came
 * back to the side already on screen), and the sheet still narrows and returns without
 * swapping its text.
 */
export function flipAt(ageMs: number, from: StickySide, to: StickySide): FlipFrame {
  const age = Math.min(FLIP.totalMs, Math.max(0, ageMs));
  const textAlpha =
    age <= FLIP.textOutMs
      ? 1 - age / FLIP.textOutMs
      : age >= FLIP.totalMs - FLIP.textInMs
        ? clamp01((age - (FLIP.totalMs - FLIP.textInMs)) / FLIP.textInMs)
        : 0;

  if (age >= FLIP.closeMs) {
    const open = (age - FLIP.closeMs) / FLIP.openMs;
    return {
      side: to,
      scale: FLIP.edgeScale + (1 - FLIP.edgeScale) * easeCubic(open, OPEN_CURVE),
      textAlpha,
    };
  }
  const close = age / FLIP.closeMs;
  return {
    side: from,
    scale: 1 - (1 - FLIP.edgeScale) * easeCubic(close, CLOSE_CURVE),
    textAlpha,
  };
}

/**
 * Where on the closing curve a sheet is already narrow: used to restart a reversed turn
 * without snapping the paper back to flat first.
 */
export function closeAgeForScale(scale: number): number {
  const eased = (1 - Math.min(1, Math.max(FLIP.edgeScale, scale))) / (1 - FLIP.edgeScale);
  return inverseEaseCubic(eased, CLOSE_CURVE) * FLIP.closeMs;
}

/** The same for a sheet that is opening again: the age that matches its scale. */
export function openAgeForScale(scale: number): number {
  const eased = (Math.min(1, Math.max(FLIP.edgeScale, scale)) - FLIP.edgeScale) / (1 - FLIP.edgeScale);
  return FLIP.closeMs + inverseEaseCubic(eased, OPEN_CURVE) * FLIP.openMs;
}
