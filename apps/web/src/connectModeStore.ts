import type { ConnectorSide, Widget } from "@remo/model";
import { nearestAnchor } from "./canvasGeometry";

/**
 * "Draw a line from this object" asked outside the canvas (ADR-367).
 *
 * The bar's «Connect», the panel and the search live beside the canvas, while the mode
 * itself — a line that follows the pointer until the next click or Escape — belongs to the
 * gesture machine (ADR-080). This channel lets them ask for it without a second mode.
 */
const listeners = new Set<(fromId: string) => void>();

export function startConnectFrom(fromId: string): void {
  for (const listener of listeners) listener(fromId);
}

export function onConnectRequest(listener: (fromId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The side a line leaves when no side was chosen: the one nearest to where it goes. */
export function sideFacing(widget: Widget | undefined, point: { x: number; y: number }): ConnectorSide {
  return widget ? nearestAnchor(widget, point).side : "right";
}
