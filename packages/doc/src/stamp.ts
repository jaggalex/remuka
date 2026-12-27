import type { Widget } from "@remo/model";
import type { BoardDocument } from "./board";

/**
 * Who made an object and when, written once at creation (ADR-046, ADR-372).
 *
 * The person's name lives in their browser, so the document records who was there at the
 * time rather than asking later. A stamp the object already has is kept.
 */
export function stamped(board: BoardDocument, widget: Widget): Widget {
  return {
    ...widget,
    ...(board.author && !widget.createdBy ? { createdBy: board.author } : {}),
    ...(widget.createdAt ? {} : { createdAt: Date.now() }),
  };
}
