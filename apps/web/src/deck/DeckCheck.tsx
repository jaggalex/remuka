import { useMemo } from "react";
import type { Widget } from "@remo/model";
import { Button, Icon } from "@remo/ui";
import { useI18n } from "../i18n";
import { DECK_ISSUE_LABEL, type DeckIssue } from "./checkDeck";
import { deckCheckTitleKey } from "./deckPanelMetrics";

export interface DeckCheckProps {
  /** The panel's shared check pass; the sorter reads the same list for its card marks. */
  issues: readonly DeckIssue[];
  /** Ordered slide ids, the same list the sorter renders. */
  slides: readonly string[];
  /** Resolved slide names, in the same order as `slides`. */
  names: readonly string[];
  widgets: readonly Widget[];
  onSelect: (ids: string[]) => void;
  onFit: (widget: Widget) => void;
  onHide: () => void;
}

/**
 * The check block over the sorter (ADR-337, BUILD-BRIEF §11).
 *
 * The panel runs the one check pass when the block opens and reuses it for the card
 * marks; a repaint of the canvas does not re-measure text. “Show” selects the offending
 * object (or the slide) and focuses its card; “Fit” is the one safe correction, and it
 * exists only for the off-format rule.
 *
 * The presentation follows the Figma panel: a header with the counted noun, compact
 * warning rows with the alert icon, and the actions on the row. The kind chips are not
 * in the panel frame and are deliberately absent; the full check logic still runs.
 */
export function DeckCheck({
  issues,
  slides,
  names,
  widgets,
  onSelect,
  onFit,
  onHide,
}: DeckCheckProps) {
  const { t, lang } = useI18n();
  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);
  const slideNames = new Map(
    slides.map((id, index) => [id, { n: index + 1, name: names[index] ?? id }]),
  );
  const title = t(deckCheckTitleKey(lang, issues.length), { count: issues.length });

  if (issues.length === 0) {
    return (
      <div className="deck-check">
        <div className="deck-notice is-success" role="status">
          <Icon name="check" size={16} />
          <span>{t("deck.check.ok")}</span>
        </div>
      </div>
    );
  }

  const show = (issue: DeckIssue) => {
    onSelect(issue.objectIds.length ? issue.objectIds : [issue.slideId]);
    document.getElementById(`deck-slide-${issue.slideId}`)?.focus();
  };

  const fit = (issue: DeckIssue) => {
    const widget = byId.get(issue.slideId);
    if (widget) onFit(widget);
  };

  return (
    <div className="deck-check">
      <div className="deck-check-head">
        <strong>{title}</strong>
        <Button variant="ghost" size="compact" onClick={onHide}>
          {t("deck.check.hide")}
        </Button>
      </div>
      <ul className="deck-check-list" aria-label={title}>
        {issues.map((issue) => {
          const at = slideNames.get(issue.slideId);
          return (
            <li key={issue.id}>
              <Icon name="alert" size={16} />
              <span className="deck-check-text">
                <span className="deck-check-what">{t(DECK_ISSUE_LABEL[issue.kind])}</span>
                {at && (
                  <span className="deck-check-where">
                    {t("deck.check.slide", { n: at.n, name: at.name })}
                  </span>
                )}
              </span>
              <span className="deck-check-actions">
                <Button variant="ghost" size="compact" onClick={() => show(issue)}>
                  {t("deck.check.show")}
                </Button>
                {issue.kind === "offFormat" && (
                  <Button variant="ghost" size="compact" onClick={() => fit(issue)}>
                    {t("deck.check.fit")}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
