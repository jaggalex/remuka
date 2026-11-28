import { frameLabelFont, frameLabelWidth } from "@remo/canvas";

/**
 * The width of the rename control over a frame's painted name plate, in screen pixels
 * (T322).
 *
 * The canvas paints the name on an ink plate as wide as the text plus its padding
 * (`frameLabelWidth`); the DOM button over it is the same rectangle made focusable
 * (ADR-267). The button used to be as wide as its own invisible text, without the
 * plate's padding, so the view badge that follows it in the strip started inside the
 * plate and covered the name. The button now takes the plate's width, so the badge
 * begins where the plate ends.
 */
export function titleControlWidth(
  title: string,
  zoom: number,
  fontFamily: string,
  measure: (text: string, font: string) => number,
): number {
  const font = frameLabelFont(fontFamily);
  return frameLabelWidth({ measureText: (text) => ({ width: measure(text, font) }) }, title) * zoom;
}
