import { BACK_TEXT_TOP } from "@remo/canvas";
import { hasBackSide, type Widget } from "@remo/model";
import type { EditorTarget } from "./InlineEditor";
import { useI18n } from "./i18n";

/**
 * The side tag above an open editor (ADR-320, the design's Flip/EditorTag).
 *
 * A two-sided note must say which side is being edited and whether the answer is already
 * visible to the room. The tag is a polite live region: a section flip while the writer
 * is typing changes the words once, without moving the caret.
 */
export function EditorSideTag({
  target,
  resolve,
  answersVisible,
  zoom,
}: {
  target: EditorTarget | null;
  resolve: (id: string) => Widget | undefined;
  answersVisible: readonly string[];
  zoom: number;
}) {
  const { t } = useI18n();
  if (!target) return null;
  const widget = resolve(target.id);
  if (!widget || widget.type !== "sticky_note") return null;
  const side = target.side ?? "front";
  const hasBack = hasBackSide(widget);
  if (side !== "back" && !hasBack) return null;
  const parent = widget.parentId ? resolve(widget.parentId) : undefined;
  const shown = parent?.type === "frame" && answersVisible.includes(parent.id);
  const publicBack = side === "back" && shown;
  const text =
    side === "back"
      ? shown
        ? t("sticky.backVisible")
        : t("sticky.backPrivate")
      : t("sticky.frontSide");
  const top = target.rect.top - (side === "back" ? BACK_TEXT_TOP * zoom : 0) - 26;
  return (
    <span
      className={`editor-side-tag${publicBack ? " is-public" : ""}`}
      role="status"
      aria-live="polite"
      style={{ left: target.rect.left, top }}
    >
      {text}
    </span>
  );
}
