import { Button, IconButton } from "@remo/ui";
import { useI18n } from "../i18n";
import { type StageGeometry, stageBarLayout } from "./stageGeometry";

/**
 * The presenter's only chrome on the deck stage (ADR-337, BUILD-BRIEF §12.3).
 *
 * The bar is dark regardless of the interface theme: it belongs to the stage, not to
 * the app. It carries the slide counter, the two arrows, notes, full screen and the way
 * out; a table step adds its column/row line, a quiz replaces the counter with its card
 * number and exposes the reveal action. The phone size is icon-only and has no notes
 * button, because the notes window is a desktop surface (brief §13).
 *
 * The desktop/tablet bar reproduces the mockup's compact controls and its two hairline
 * dividers (Figma 167:2795, 174:156372). The phone keeps 32 px touch targets instead of
 * the mockup's 28 px ones (brief §16), so its dividers are dropped and the counter is
 * sized by its digits; that is what keeps the bar at 188 px rather than 210.
 */
export interface DeckPresenterBarProps {
  geometry: StageGeometry;
  /** 1-based number of the slide in the deck, and the deck's slide count. */
  slideNumber: number;
  slideTotal: number;
  quiz: { index: number; total: number; reveal: boolean } | null;
  /** The table step line, already formatted, or empty for a whole-slide step. */
  stepLabel: string;
  atEnd: boolean;
  fullscreen: boolean;
  idle: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onReveal: () => void;
  onNotes: () => void;
  onToggleFullscreen: () => void;
  onExit: () => void;
}

export function DeckPresenterBar({
  geometry,
  slideNumber,
  slideTotal,
  quiz,
  stepLabel,
  atEnd,
  fullscreen,
  idle,
  onPrevious,
  onNext,
  onReveal,
  onNotes,
  onToggleFullscreen,
  onExit,
}: DeckPresenterBarProps) {
  const { t } = useI18n();
  const previousLabel = quiz ? t("quiz.previous") : t("presentation.previous");
  const nextLabel = quiz ? t("quiz.next") : t("presentation.next");
  const bar = stageBarLayout(geometry);
  const size: "compact" | undefined = bar.control === 28 ? "compact" : undefined;
  return (
    <div
      className={`deck-stage-bar${geometry.iconOnly ? " is-icon-only" : ""}${idle ? " is-idle" : ""}`}
      style={{ height: geometry.bar.height, maxWidth: geometry.bar.maxWidth }}
      role="toolbar"
      aria-label={t("deck.stage.controls")}
      aria-orientation="horizontal"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <IconButton
        icon="chevron-left"
        size={size}
        className="deck-stage-prev"
        label={previousLabel}
        onClick={onPrevious}
      />
      <span
        className="deck-stage-count"
        style={bar.counter ? { minWidth: bar.counter } : undefined}
      >
        {quiz
          ? geometry.iconOnly
            ? `${quiz.index + 1} / ${quiz.total}`
            : t("quiz.card", { current: quiz.index + 1, total: quiz.total })
          : `${slideNumber} / ${slideTotal}`}
      </span>
      {quiz ? (
        <Button
          variant="primary"
          size={size}
          className="deck-stage-reveal"
          onClick={onReveal}
        >
          {quiz.reveal ? t("quiz.next") : t("quiz.reveal")}
        </Button>
      ) : (
        <IconButton
          icon="chevron-right"
          size={size}
          className="deck-stage-next"
          label={nextLabel}
          disabled={atEnd}
          aria-describedby={atEnd ? "deck-stage-end" : undefined}
          onClick={onNext}
        />
      )}
      {stepLabel && geometry.showStep && (
        <span className="deck-stage-step" title={stepLabel}>
          {stepLabel}
        </span>
      )}
      {bar.dividers && <span className="deck-stage-divider" aria-hidden="true" />}
      {geometry.showNotes && (
        <Button
          variant="ghost"
          size="compact"
          icon="notes"
          className="deck-stage-notes"
          onClick={onNotes}
        >
          {t("deck.notes")}
        </Button>
      )}
      <IconButton
        icon={fullscreen ? "fullscreen-exit" : "fullscreen"}
        size={size}
        label={fullscreen ? t("deck.stage.fullscreenExit") : t("deck.stage.fullscreen")}
        selected={fullscreen}
        aria-pressed={fullscreen}
        onClick={onToggleFullscreen}
      />
      {bar.dividers && <span className="deck-stage-divider" aria-hidden="true" />}
      {geometry.iconOnly ? (
        <IconButton
          icon="close"
          className="deck-stage-exit"
          label={t("deck.stage.exit")}
          onClick={onExit}
        />
      ) : (
        <Button variant="ghost" size="compact" className="deck-stage-exit" onClick={onExit}>
          {t("deck.stage.exit")}
        </Button>
      )}
    </div>
  );
}
