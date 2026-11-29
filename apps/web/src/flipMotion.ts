import {
  FLIP,
  closeAgeForScale,
  flipAt,
  isVisible,
  openAgeForScale,
  visibleWorldRect,
  type Camera,
  type FlipFrame,
} from "@remo/canvas";
import type { StickySide, Widget } from "@remo/model";

/**
 * Which two-sided notes are turning, and at what point of the turn (ADR-320 §4, Д2).
 *
 * The painter is a pure function of time; this class is the clock it reads. Every painted
 * frame feeds it the document, and a note whose confirmed side changed while it stays in
 * the same section starts a turn. The trigger is the note's own side, not the command:
 * dragging a note into a section whose answers are shown changes its parent as well, and
 * that note must appear on its answer at once (SPEC §4).
 *
 * Only notes that are on screen when the change lands begin a turn. A note that scrolls
 * into view later draws the confirmed side immediately — the same rule as a late joiner —
 * so there is no need to guess which notes an animation "should" have reached.
 *
 * No React, no DOM: the frame loop owns the timing, so a skipped frame does not make the
 * paper jump and a still room costs nothing.
 */

/**
 * More notes than this on screen at once: the wall of paper changes instantly (SPEC §4).
 *
 * The 1000-note section measured in `e2e/perf-flip.spec.ts` turns at about 20 ms a frame
 * on a laptop; the budget leaves room for a row more before the effect would cost more
 * than it tells. A 10 000-object room falls back to the confirmed side at once.
 */
export const FLIP_BUDGET = 1200;

interface Turn {
  from: StickySide;
  to: StickySide;
  startedAt: number;
}

export interface FlipReadout extends FlipFrame {
  id: string;
  /** How far into the turn the painted frame was. */
  ageMs: number;
}

const other = (side: StickySide): StickySide => (side === "back" ? "front" : "back");
const sideOfNote = (widget: Widget): StickySide => (widget.side === "back" ? "back" : "front");

export class FlipMotion {
  /** The side and section each note had at the previous paint. */
  private known = new Map<string, { side: StickySide; parentId: string | null }>();
  private lastWidgets: Widget[] | null = null;
  private turns = new Map<string, Turn>();
  private seeded = false;

  /**
   * Feed the document for this frame; a confirmed change starts the turns.
   *
   * `calm` is `prefers-reduced-motion`: the confirmed side is drawn at once, and any turn
   * in flight stops where it is rather than snapping the paper.
   */
  update(
    now: number,
    widgets: Widget[],
    input: { calm: boolean; camera: Camera; viewport: { width: number; height: number } },
  ): void {
    if (input.calm) {
      this.turns.clear();
      this.remember(widgets);
      return;
    }
    if (widgets === this.lastWidgets) return;
    this.lastWidgets = widgets;

    if (!this.seeded) {
      this.seeded = true;
      this.remember(widgets);
      return;
    }

    const visible = visibleWorldRect(input.camera, input.viewport);
    const changed: Array<{ id: string; side: StickySide }> = [];
    const next = new Map<string, { side: StickySide; parentId: string | null }>();

    for (const widget of widgets) {
      if (widget.type !== "sticky_note") continue;
      const parentId = widget.parentId ?? null;
      const side = sideOfNote(widget);
      next.set(widget.id, { side, parentId });
      const before = this.known.get(widget.id);
      // A new note, or one carried into another section, is not a turn: its parent
      // changed too, and the answer must be on screen the moment it lands.
      if (!before || before.side === side || before.parentId !== parentId) continue;
      if (isVisible(widget, visible)) changed.push({ id: widget.id, side });
    }

    // A note that left the document takes its turn with it.
    for (const id of this.turns.keys()) if (!next.has(id)) this.turns.delete(id);
    this.known = next;

    // A wall of paper is where the effect stops reading as one sheet turning and starts
    // costing a frame per note; the confirmed side is already the right answer.
    if (changed.length > FLIP_BUDGET) {
      for (const { id } of changed) this.turns.delete(id);
      return;
    }
    for (const { id, side } of changed) this.start(id, side, now);
  }

  /** How the note turns at `now`, or null when it draws its confirmed side. */
  frameOf(id: string, now: number): FlipFrame | null {
    const turn = this.turns.get(id);
    if (!turn) return null;
    const age = now - turn.startedAt;
    if (age >= FLIP.totalMs) {
      this.turns.delete(id);
      return null;
    }
    return flipAt(age, turn.from, turn.to);
  }

  /** Some note is still turning: paint another frame. */
  moving(now: number): boolean {
    let moving = false;
    for (const [id, turn] of this.turns) {
      if (now - turn.startedAt >= FLIP.totalMs) {
        this.turns.delete(id);
        continue;
      }
      moving = true;
    }
    return moving;
  }

  /**
   * The turn as painted, for the development probe only.
   *
   * Reading steps nothing: a browser scenario samples the same numbers the painter used,
   * so sampling cannot change what people see.
   */
  readout(now: number): FlipReadout[] {
    const result: FlipReadout[] = [];
    for (const [id, turn] of this.turns) {
      const age = now - turn.startedAt;
      if (age < 0 || age >= FLIP.totalMs) continue;
      result.push({ id, ageMs: age, ...flipAt(age, turn.from, turn.to) });
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Forget everything: a room switch must not turn a note from another room. */
  reset(): void {
    this.known.clear();
    this.turns.clear();
    this.lastWidgets = null;
    this.seeded = false;
  }

  private remember(widgets: Widget[]): void {
    this.known.clear();
    for (const widget of widgets) {
      if (widget.type !== "sticky_note") continue;
      this.known.set(widget.id, {
        side: sideOfNote(widget),
        parentId: widget.parentId ?? null,
      });
    }
  }

  private start(id: string, target: StickySide, now: number): void {
    const turn = this.turns.get(id);
    if (!turn || now - turn.startedAt >= FLIP.totalMs) {
      this.turns.set(id, { from: other(target), to: target, startedAt: now });
      return;
    }
    if (turn.to === target) return;
    // The command came back while the paper was still moving. Continue from the angle
    // already on screen: finish closing to the new side, or open back to the old one,
    // instead of snapping the sheet flat first (SPEC §4: end on the latest side).
    const current = flipAt(now - turn.startedAt, turn.from, turn.to);
    if (current.side === target) {
      this.turns.set(id, {
        from: target,
        to: target,
        startedAt: now - openAgeForScale(current.scale),
      });
    } else {
      this.turns.set(id, {
        from: current.side,
        to: target,
        startedAt: now - closeAgeForScale(current.scale),
      });
    }
  }
}
