import { hasBackSide, type Widget } from "@remo/model";
import type { Camera } from "@remo/canvas";
import { SectionAnswersBar } from "./SectionAnswersBar";
import { useSectionAnswers } from "./useSectionAnswers";
import { sectionAnswersTarget } from "./floatingTargets";
import { useAnswersAttention } from "./useAnswersAttention";

/**
 * The section answer command, bound to the one selected section (ADR-320).
 *
 * Kept out of `BoardCanvas` so the gesture and paint composition stays under its line
 * budget; the layer owns the request state, the count and the placement, and the bar
 * owns the eight visible states.
 */
export function SectionAnswersLayer({
  widgets,
  answersVisible,
  canFacilitate,
  connected,
  camera,
  viewport,
  selectedIds,
  presenting,
  synced,
  onGoToSection,
  resolve,
}: {
  widgets: Widget[];
  answersVisible: readonly string[];
  canFacilitate: boolean;
  connected: boolean;
  camera: Camera;
  viewport: { width: number; height: number };
  selectedIds: readonly string[];
  presenting: boolean;
  synced: boolean;
  onGoToSection: (frameId: string) => void;
  resolve: (id: string) => Widget | undefined;
}) {
  const answers = useSectionAnswers({ connected });
  useAnswersAttention({
    answersVisible,
    synced,
    camera,
    viewport,
    widgets,
    onGoToSection,
  });
  if (presenting || !canFacilitate || selectedIds.length !== 1) return null;
  const frame = resolve(selectedIds[0]!);
  if (!frame || frame.type !== "frame") return null;

  const count = widgets.filter(
    (widget) =>
      widget.type === "sticky_note" &&
      widget.parentId === frame.id &&
      hasBackSide(widget),
  ).length;
  const shown = answersVisible.includes(frame.id);
  // No command, no sheet: at 390 an empty section would only cover the inspector.
  if (viewport.width <= 900 && !shown && count === 0) return null;
  const pending = answers.pending?.frameId === frame.id ? answers.pending.target : null;
  const error = answers.error?.frameId === frame.id ? answers.error.target : null;
  const placement = sectionAnswersTarget({
    widget: frame,
    frame: { camera, viewport },
  });

  return (
    <SectionAnswersBar
      frame={frame}
      count={count}
      shown={shown}
      pending={pending}
      error={error}
      offline={!connected}
      placement={placement}
      mobile={viewport.width <= 900}
      onShow={() => void answers.run(frame.id, "answers")}
      onHide={() => void answers.run(frame.id, "questions")}
      onRetry={() => void answers.run(frame.id, error ?? (shown ? "questions" : "answers"))}
    />
  );
}
