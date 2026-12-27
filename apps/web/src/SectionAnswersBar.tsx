import { useId } from "react";
import { Button, Icon } from "@remo/ui";
import type { Widget } from "@remo/model";
import { useEdge } from "./edges/canvasEdges";
import { useI18n } from "./i18n";
import { ObjectBar } from "./object-panel/ObjectBar";
import { requestQuizStart } from "./quizStart";
import type { AnswersTarget } from "./useSectionAnswers";

/**
 * The section's answer command (ADR-320).
 *
 * The bar is the one place a facilitator shows and hides a section's answers. Its
 * primary action keeps the same slot through every state: ready, showing, hiding,
 * refused; the section name, the two-sided count and the confirmed status sit to its
 * right. A reader gets no bar: the result is the chip beside the section title.
 */
export interface SectionAnswersBarProps {
  frame: Widget;
  count: number;
  shown: boolean;
  pending: AnswersTarget | null;
  error: AnswersTarget | null;
  offline: boolean;
  placement: { left: number; top: number } | null;
  mobile: boolean;
  onShow: () => void;
  onHide: () => void;
  onRetry: () => void;
}

export function SectionAnswersBar({
  frame,
  count,
  shown,
  pending,
  error,
  offline,
  placement,
  mobile,
  onShow,
  onHide,
  onRetry,
}: SectionAnswersBarProps) {
  const { t, typeCount } = useI18n();
  const edge = useEdge("sheet");
  const hintId = useId();
  const showPeekHint = count > 0 && !shown;
  const name = frame.title?.trim() || t("section.title.placeholder");
  const action = shown ? "questions" : "answers";
  const actionLabel = shown ? t("section.hideAnswers") : t("section.showAnswers");
  const pendingLabel = shown ? t("section.hidingAnswers") : t("section.showingAnswers");
  const refused = error === action;
  const canAct = count > 0 || shown;
  const countText =
    count > 0
      ? `${typeCount("sticky_note", count)} ${t("section.twoSidedSuffix")}`
      : t("section.noBacks");

  const content = (
    <>
      {canAct && !refused && (
        <Button
          variant="primary"
          size="compact"
          icon={shown ? "eye-off" : "eye"}
          // `loading` disables the button, and a disabled button drops focus while the
          // server answers. The pending label and guard in `useSectionAnswers` do the
          // job instead, so a keyboard user keeps the same element (ADR-320 §5).
          aria-busy={pending === action || undefined}
          disabled={offline}
          aria-label={`${actionLabel} · ${name}`}
          onClick={shown ? onHide : onShow}
        >
          {pending === action ? pendingLabel : actionLabel}
        </Button>
      )}
      {refused && (
        <Button
          variant="secondary"
          size="compact"
          aria-label={`${t("section.retry")} · ${name}`}
          onClick={onRetry}
        >
          {t("section.retry")}
        </Button>
      )}
      {count > 0 && (
        <Button
          variant="secondary"
          size="compact"
          icon="play"
          aria-label={`${t("quiz.start")} · ${name}`}
          aria-describedby={showPeekHint ? hintId : undefined}
          onClick={() => requestQuizStart(frame.id)}
        >
          {t("quiz.start")}
        </Button>
      )}
      {canAct && <span className="sb-divider" aria-hidden="true" />}
      <span className="section-answers-scope">
        <span className="section-answers-name" title={name}>
          {name}
        </span>
        <span className="section-answers-count">{countText}</span>
      </span>
      {showPeekHint && (
        <span id={hintId} className="section-answers-peek-hint">
          {t("quiz.peekHint")}
        </span>
      )}
      {shown && <span className="section-answers-chip">{t("section.answersShown")}</span>}
      {refused && (
        <span className="section-answers-notice is-error">
          <Icon name="alert" size={16} />
          {t(error === "questions" ? "section.rejectedHide" : "section.rejected")}
        </span>
      )}
      {offline && !refused && (
        <span className="section-answers-notice" title={t("section.offlineFull")}>
          <Icon name="offline" size={16} />
          {t("section.offline")}
        </span>
      )}
    </>
  );

  if (mobile) {
    return (
      <div
        ref={edge}
        className="section-answers-sheet"
        role="toolbar"
        aria-label={`${t("section.title")}: ${name}`}
      >
        {content}
      </div>
    );
  }
  if (!placement) return null;
  return (
    <ObjectBar
      placement={placement}
      label={`${t("section.title")}: ${name}`}
      className="section-answers-bar"
    >
      {content}
    </ObjectBar>
  );
}
