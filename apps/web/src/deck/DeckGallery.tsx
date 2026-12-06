import { Dialog } from "@remo/ui";
import {
  DECK_LAYOUTS,
  type DeckFormatId,
  type DeckLayout,
  type DeckTheme,
} from "@remo/deck";
import { ink } from "@remo/model";
import { useI18n, type TranslationKey } from "../i18n";

/**
 * The layout gallery (ADR-337, BUILD-BRIEF §8).
 *
 * Eight layouts plus a blank slide. The preview is a sketch of the layout's own boxes,
 * painted on the current theme paper: no canvas renderer, no duplicated geometry. The
 * names come from `@remo/deck` (data); the one-line purposes are i18n strings.
 *
 * The dialog is 720 × 636 at desktop, not content-sized: four 156 × 160 cards, a
 * divider, then the blank option at 156 × 160 beside its explanation. The blank option
 * used to be a full-width preview, which made the dialog 222 px taller than the mockup.
 */

function percent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`;
}

function MiniPreview({ layout, theme }: { layout: DeckLayout; theme: DeckTheme }) {
  return (
    <span
      className="deck-mini"
      style={{ background: theme.paper }}
      aria-hidden="true"
    >
      <span className="deck-mini-frame">
        {layout.decor.map((decor) => {
          const box = layout.boxes[decor.name];
          if (!box) return null;
          return (
            <span
              key={decor.name}
              className="deck-mini-plate"
              style={{
                left: percent(box.x),
                top: percent(box.y),
                width: percent(box.w),
                height: percent(box.h),
                background: decor.style.fillColor === "deck-surface" ? theme.surface : theme.accent,
              }}
            />
          );
        })}
        {layout.slots.map((slot) => {
          const box = layout.boxes[slot.name];
          if (!box) return null;
          const accent = slot.style.color === "deck-accent";
          const colour = accent
            ? theme.accent
            : ink(theme.paper, slot.style.role === "caption" ? "muted" : "text");
          if (slot.type === "image") {
            return (
              <span
                key={slot.name}
                className="deck-mini-plate"
                style={{
                  left: percent(box.x),
                  top: percent(box.y),
                  width: percent(box.w),
                  height: percent(box.h),
                  background: theme.surface,
                }}
              />
            );
          }
          if (accent) {
            return (
              <span
                key={slot.name}
                className="deck-mini-accent"
                style={{
                  left: percent(box.x),
                  top: percent(box.y),
                  width: percent(box.w * 0.68),
                  height: percent(box.h * 0.55),
                  background: colour,
                }}
              />
            );
          }
          const lines =
            slot.type === "bullets" ? 3 : slot.type === "text" && slot.style.role === "title" ? 2 : 2;
          return (
            <span
              key={slot.name}
              className="deck-mini-lines"
              style={{
                left: percent(box.x),
                top: percent(box.y),
                width: percent(box.w),
                height: percent(box.h),
              }}
            >
              {Array.from({ length: lines }, (_, index) => (
                <span
                  key={index}
                  className="deck-mini-line"
                  style={{
                    background: colour,
                    // A ragged right edge reads as text rather than a filled box.
                    width: `${[92, 78, 61][index] ?? 61}%`,
                  }}
                />
              ))}
            </span>
          );
        })}
      </span>
    </span>
  );
}

export function DeckGallery({
  theme,
  format,
  onPick,
  onClose,
}: {
  theme: DeckTheme;
  format: DeckFormatId;
  onPick: (layout: DeckLayout["id"] | "blank") => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  return (
    <Dialog
      title={t("deck.gallery.title")}
      description={t("deck.gallery.description")}
      size="lg"
      className="deck-gallery"
      onClose={onClose}
    >
      <div className="deck-gallery-grid" role="listbox" aria-label={t("deck.gallery.label")}>
        {DECK_LAYOUTS.map((layout) => (
          <button
            key={layout.id}
            type="button"
            role="option"
            aria-selected={false}
            className="deck-layout-card"
            onClick={() => onPick(layout.id)}
          >
            <MiniPreview layout={layout} theme={theme} />
            <span className="deck-layout-name">{layout.name[lang]}</span>
            <span className="deck-layout-desc">
              {t(`deck.layout.${layout.id}.desc` as TranslationKey)}
            </span>
          </button>
        ))}
      </div>
      <div className="deck-gallery-sep" role="presentation" />
      <div className="deck-gallery-blank">
        <div
          className="deck-gallery-blank-list"
          role="listbox"
          aria-label={t("deck.blank")}
        >
          <button
            type="button"
            role="option"
            aria-selected={false}
            className="deck-layout-card"
            onClick={() => onPick("blank")}
          >
            <span
              className="deck-mini deck-mini-blank"
              style={{ background: theme.paper }}
              aria-hidden="true"
            />
            <span className="deck-layout-name">{t("deck.blank")}</span>
            <span className="deck-layout-desc">{t("deck.blank.desc")}</span>
          </button>
        </div>
        <p className="deck-gallery-hint">{t("deck.blank.hint", { format })}</p>
      </div>
    </Dialog>
  );
}
