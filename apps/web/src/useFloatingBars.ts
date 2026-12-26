import { useMemo } from "react";
import type { Camera, CanvasPalette } from "@remo/canvas";
import type { TextMarks, Widget } from "@remo/model";
import type { ArrangeBarTarget } from "./ArrangeBar";
import type { ConnectorBarTarget } from "./ConnectorBar";
import * as floating from "./floatingTargets";
import type { BoardSettings } from "./settings";
import type { StickyBarTarget } from "./StickyBar";
import type { ImageBarTarget } from "./object-panel/ImagePanel";
import type { MoreBarTarget } from "./object-panel/MoreBar";
import type { BarPlacement } from "./object-panel/barSpot";
import { areaAt } from "./selection-ui/placement";
import { useCoarsePointer } from "./useCoarsePointer";

/**
 * Where the floating bars go, and whether they exist at all.
 *
 * The bars share one frame (the screen) and one rule: a reader gets none of those that
 * write, because the socket would refuse it (ADR-062). A selection left without a bar gets
 * `⋯` where the main pointer is a finger (ADR-364 §2). Positions are computed in
 * screen space so the bar sits on its target at any zoom.
 */
export function useFloatingBars({
  camera,
  viewport,
  settings,
  selectedIds,
  hidden: busy,
  readOnly,
  noteMarks,
  editingId,
  resolve,
  palette,
}: {
  camera: Camera;
  viewport: { width: number; height: number };
  settings: BoardSettings;
  selectedIds: readonly string[];
  /** Nothing may stand over the board now: a gesture, or several objects being chosen. */
  hidden: boolean;
  readOnly: boolean;
  editingId: string | null;
  noteMarks: (id: string, side?: "front" | "back") => TextMarks | null;
  resolve: (id: string) => Widget | undefined;
  /** The canvas palette: a caption's ground, and the colour window's warning (ADR-273). */
  palette: CanvasPalette;
}): {
  stickyBar: StickyBarTarget | null;
  arrangeBar: ArrangeBarTarget | null;
  connectorBar: ConnectorBarTarget | null;
  imageBar: ImageBarTarget | null;
  moreBar: MoreBarTarget | null;
} {
  const hidden = busy || readOnly;
  const finger = useCoarsePointer();
  /** Screen frame the floating bars are placed in. */
  const frame = useMemo<floating.Frame>(() => ({ camera, viewport }), [camera, viewport]);

  const stickyBar = useMemo<StickyBarTarget | null>(() => {
    if (hidden) return null;
    if (selectedIds.length !== 1) return null;
    const widget = resolve(selectedIds[0]!);
    if (!widget) return null;
    const marks = noteMarks(widget.id, widget.side ?? "front");
    return floating.noteBarTarget({ widget, frame, settings, marks, editing: editingId === widget.id, palette, resolve });
  }, [frame, editingId, noteMarks, hidden, selectedIds, settings, resolve, palette]);

  /** The arrange bar's target: two or more selected objects. */
  const arrangeBar = useMemo<ArrangeBarTarget | null>(
    () => (hidden ? null : floating.arrangeBarTarget({ selectedIds, frame, resolve })),
    [frame, hidden, selectedIds, resolve],
  );

  /** Where the connector bar goes: just above the selected line's box. */
  const connectorBar = useMemo<ConnectorBarTarget | null>(() => {
    if (hidden) return null;
    if (selectedIds.length !== 1) return null;
    const widget = resolve(selectedIds[0]!);
    if (!widget) return null;
    return floating.connectorBarTarget({ widget, frame, settings, resolve, palette });
  }, [frame, hidden, selectedIds, settings, resolve, palette]);

  /** The picture bar: one image, and not for a reader (every action is a write). */
  const imageBar = useMemo<ImageBarTarget | null>(() => {
    if (hidden) return null;
    if (selectedIds.length !== 1) return null;
    const widget = resolve(selectedIds[0]!);
    if (!widget) return null;
    return floating.imageBarTarget({ widget, frame });
  }, [frame, hidden, selectedIds, resolve]);

  const ownBar = Boolean(stickyBar?.editable || arrangeBar || connectorBar || imageBar);
  const moreBar = useMemo<MoreBarTarget | null>(() => {
    if (!finger || busy || editingId || ownBar || !selectedIds.length) return null;
    const sole = selectedIds.length === 1 ? resolve(selectedIds[0]!) : undefined;
    const taken = [];
    // «Add column» stands at the top left, the section's answers over its corner.
    if (sole?.type === "kanban" && !readOnly) taken.push(areaAt(0, 0, 420, 68));
    if (sole?.type === "frame" && !readOnly && viewport.width > 900) {
      const answers = floating.sectionAnswersTarget({ widget: sole, frame })!;
      taken.push(areaAt(answers.left, answers.top, 908, 39));
    }
    return floating.moreBarTarget({ selectedIds, frame, settings, resolve, taken });
  }, [finger, busy, editingId, ownBar, selectedIds, frame, settings, resolve, readOnly, viewport.width]);

  const about = useMemo(
    () => (busy || editingId ? undefined : floating.barSubject({ selectedIds, frame, settings, resolve })),
    [busy, editingId, selectedIds, frame, settings, resolve],
  );
  const placed = <T extends { placement: BarPlacement }>(bar: T | null): T | null =>
    bar && { ...bar, placement: { ...bar.placement, about } };
  return {
    stickyBar: placed(stickyBar),
    arrangeBar: placed(arrangeBar),
    connectorBar: placed(connectorBar),
    imageBar: placed(imageBar),
    moreBar: placed(moreBar),
  };
}
