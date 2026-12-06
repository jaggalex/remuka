import type { Presence } from "@remo/doc";
import type { CSSProperties } from "react";
import { cursorName, REMOTE_CURSOR, REMOTE_CURSOR_ARROW } from "../remoteCursor";

/** The arrow as SVG points; the viewBox is one pixel per board-cursor unit. */
const ARROW_POINTS = REMOTE_CURSOR_ARROW.map(([x, y]) => `${x},${y}`).join(" ");

/**
 * The presenting peer's cursor on the audience stage (ADR-337 §12).
 *
 * This is the board's own pointer and name plate, drawn as DOM instead of on the canvas:
 * the stage repaints the whole slide when its picture changes, and a cursor moving over
 * it must cost nothing. The stage owns the world → screen mapping and passes a screen
 * point; this component only paints the peer's colour and label.
 */
export function StageCursor({
  point,
  peer,
}: {
  /** Screen coordinates of the pointer on the stage, in CSS pixels. */
  point: { x: number; y: number };
  peer: Presence;
}) {
  const name = cursorName(peer.label ?? peer.name ?? "");
  return (
    <div
      className="deck-stage-cursor"
      style={
        {
          left: point.x,
          top: point.y,
          "--deck-cursor-color": peer.color,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <svg className="deck-stage-cursor-arrow" viewBox="0 0 20 20" aria-hidden="true">
        <polygon points={ARROW_POINTS} strokeWidth={REMOTE_CURSOR.halo} />
      </svg>
      {name && <span className="deck-stage-cursor-name">{name}</span>}
    </div>
  );
}
