import { DECK_THEMES, type DeckTheme, type DeckThemeId } from "@remo/deck";
import { ink } from "@remo/model";
import { Button, Icon } from "@remo/ui";
import { useI18n } from "../i18n";

/**
 * The panel's presentational blocks (ADR-337, BUILD-BRIEF §6–7).
 *
 * They own no document state: the panel decides, these render. Keeping them out of
 * `DeckPanel.tsx` is what keeps the panel under the 800-line ratchet while its
 * keyboard, drag and command plumbing stay in one place.
 */

/**
 * The collapsed row is the whole theme choice: «Тема» + the current paper/mini «Aa»
 * swatch + its name + a down chevron. The note belongs to the expanded grid only, and
 * the current theme is never repeated before the six choices.
 */
export function DeckThemePicker({
  theme,
  onChoose,
}: {
  theme: DeckTheme;
  onChoose: (id: DeckThemeId) => void;
}) {
  const { t, lang } = useI18n();
  return (
    <div className="deck-theme">
      <details className="rm-disclosure deck-theme-disclosure">
        <summary className="deck-theme-summary">
          <span className="deck-theme-label">{t("deck.theme")}</span>
          <span
            className="deck-theme-mini"
            style={{ background: theme.paper }}
            aria-hidden="true"
          >
            <span
              className="deck-theme-mini-aa"
              style={{ color: ink(theme.paper, "text") }}
            >
              Aa
            </span>
            <span
              className="deck-theme-mini-accent"
              style={{ background: theme.accent }}
            />
          </span>
          <span className="deck-theme-value">{theme.name[lang]}</span>
          <span className="deck-theme-spacer" />
          <Icon name="chevron-down" size={16} />
        </summary>
        <div className="rm-disclosure-body deck-theme-body">
          <div className="deck-swatches" role="radiogroup" aria-label={t("deck.theme")}>
            {DECK_THEMES.map((option) => {
              const selected = option.id === theme.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={option.name[lang]}
                  className={`deck-swatch${selected ? " is-selected" : ""}`}
                  onClick={() => onChoose(option.id)}
                >
                  <span
                    className="deck-swatch-paper"
                    style={{ background: option.paper }}
                  >
                    <span
                      className="deck-swatch-aa"
                      style={{ color: ink(option.paper, "text") }}
                    >
                      Aa
                    </span>
                    <span
                      className="deck-swatch-accent"
                      style={{ background: option.accent }}
                    />
                  </span>
                  <span className="deck-swatch-name">{option.name[lang]}</span>
                </button>
              );
            })}
          </div>
          <p className="deck-note">{t("deck.theme.note")}</p>
        </div>
      </details>
    </div>
  );
}

/**
 * The empty deck: a centred block, auto-width primary «+ Слайд», an outlined
 * «Добавить выделенное», and «Добавить все фреймы · N» only when the room has frames.
 * The footer is hidden in this state.
 */
export function DeckEmptyState({
  selectedCount,
  frameCount,
  onAddSlide,
  onAddSelected,
  onAddAll,
}: {
  selectedCount: number;
  frameCount: number;
  onAddSlide: () => void;
  onAddSelected: () => void;
  onAddAll: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="deck-empty">
      <h3>{t("deck.empty.title")}</h3>
      <p>{t("deck.empty.body")}</p>
      <div className="deck-empty-actions">
        <Button variant="primary" size="default" icon="plus" onClick={onAddSlide}>
          {t("deck.addSlide")}
        </Button>
        <Button
          variant="secondary"
          size="default"
          disabled={selectedCount === 0}
          onClick={onAddSelected}
        >
          {t("deck.addSelection")}
        </Button>
        {frameCount > 0 && (
          <Button variant="ghost" size="compact" onClick={onAddAll}>
            {t("deck.addAllCount", { count: frameCount })}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The footer's two rows: the authoring row (+ Слайд fills the first column, Показ is
 * auto-width) and the two ghost secondary actions side by side. No counters here —
 * «Добавить выделенное» is a verb, not a count.
 */
export function DeckFooter({
  selectedCount,
  frameCount,
  onAddSlide,
  onAddSelected,
  onAddAll,
  onStart,
}: {
  selectedCount: number;
  frameCount: number;
  onAddSlide: () => void;
  onAddSelected: () => void;
  onAddAll: () => void;
  onStart: () => void;
}) {
  const { t } = useI18n();
  return (
    <footer className="deck-foot">
      <div className="deck-foot-main">
        <Button variant="secondary" size="default" icon="plus" onClick={onAddSlide}>
          {t("deck.addSlide")}
        </Button>
        <Button variant="primary" size="default" icon="present" onClick={onStart}>
          {t("deck.present")}
        </Button>
      </div>
      <div className="deck-foot-links">
        <Button
          variant="ghost"
          size="compact"
          disabled={selectedCount === 0}
          onClick={onAddSelected}
        >
          {t("deck.addSelection")}
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={frameCount === 0}
          onClick={onAddAll}
        >
          {t("deck.addAll")}
        </Button>
      </div>
    </footer>
  );
}
