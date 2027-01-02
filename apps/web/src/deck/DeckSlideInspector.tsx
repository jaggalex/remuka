import { useEffect, useState } from "react";
import { DECK_FORMATS } from "@remo/deck";
import { patchWidget, presentationSlides, setWidgetNotes, type BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button, Disclosure, NumberField, Textarea } from "@remo/ui";
import { useI18n } from "../i18n";
import { ObjectNameField } from "../BoardObjectPanels";
import { deckFormatOf, isSlideOffFormat } from "./deckState";

/**
 * The slide section in Properties (ADR-337, BUILD-BRIEF §10).
 *
 * A deck slide is a deck value first: the format is the deck's, so this section shows
 * it and sends the author to the deck panel to change it; it never offers a per-slide
 * format or a per-slide theme. Notes and the object's own size and name are the values
 * the slide owns. The panel is presentational: the document setters are the only
 * writers, and a locked object disables every field.
 */
export function DeckSlideInspector({
  board,
  widget,
  canEdit,
  onOpenDeck,
}: {
  board: BoardDocument;
  widget: Widget;
  canEdit: boolean;
  onOpenDeck?: () => void;
}) {
  const { t } = useI18n();
  const slides = presentationSlides(board);
  const index = slides.indexOf(widget.id);
  const [notes, setNotes] = useState(widget.notes ?? "");

  useEffect(() => {
    setNotes(widget.notes ?? "");
  }, [widget.notes]);

  if (index < 0) return null;

  const format = deckFormatOf(board);
  const spec = DECK_FORMATS[format];
  const table = widget.type === "frame" && widget.layout?.kind === "table";
  const locked = !canEdit || Boolean(widget.locked);
  const offFormat = !table && isSlideOffFormat(widget, format);

  const commitNotes = () => {
    if (locked) return;
    const next = notes.trimEnd();
    if (next === (widget.notes ?? "")) return;
    setWidgetNotes(board, widget.id, next);
  };

  /** Enter on the number already there is not an edit: it must not cost an undo step. */
  const resize = (side: "width" | "height", value: number | null) => {
    if (value == null || locked || value === Math.round(widget[side])) return;
    patchWidget(board, widget.id, { [side]: value });
  };

  return (
    <section className="deck-inspector" aria-label={t("deck.inspector.title")}>
      <h3 className="deck-slide-section">{t("deck.inspector.title")}</h3>

      <div className="deck-slide-format">
        <div className="deck-slide-field">
          <span className="deck-slide-key">{t("deck.inspector.format")}</span>
          <span className="deck-slide-value">
            {table ? "—" : `${format} · ${spec.width} × ${spec.height}`}
          </span>
        </div>
        {!table && onOpenDeck && (
          <Button size="compact" variant="secondary" disabled={locked} onClick={onOpenDeck}>
            {t("deck.inspector.change")}
          </Button>
        )}
      </div>

      {table && <p className="deck-slide-hint">{t("deck.inspector.table")}</p>}

      <div className="deck-slide-position">
        <span className="deck-slide-position-label">{t("deck.inspector.positionLabel")}</span>
        <span className="deck-slide-position-value">
          {t("deck.inspector.positionValue", { index: index + 1, total: slides.length })}
        </span>
      </div>

      {offFormat && (
        <div className="deck-slide-off">
          <p>{t("deck.inspector.offFormat")}</p>
          <Button
            size="compact"
            variant="secondary"
            disabled={locked}
            onClick={() => patchWidget(board, widget.id, { width: spec.width, height: spec.height })}
          >
            {t("deck.inspector.fit")}
          </Button>
        </div>
      )}

      <div className="deck-slide-divider" />

      <label className="deck-slide-notes">
        <span className="deck-slide-notes-label">{t("deck.inspector.notes")}</span>
        <Textarea
          value={notes}
          rows={4}
          disabled={locked}
          placeholder={t("deck.inspector.notesPlaceholder")}
          onChange={(event) => setNotes(event.currentTarget.value)}
          onBlur={commitNotes}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              commitNotes();
              event.currentTarget.blur();
            }
          }}
        />
      </label>
      <p className="deck-slide-hint">{t("deck.inspector.notesHint")}</p>

      <Disclosure label={t("deck.inspector.sizeAndName")} className="deck-slide-size">
        <ObjectNameField board={board} widget={widget} disabled={locked} />
        <div className="deck-slide-size-row">
          <NumberField
            label={t("section.size.width")}
            value={widget.width}
            min={8}
            max={100000}
            suffix={t("section.size.unit")}
            size="compact"
            disabled={locked}
            increaseLabel={t("section.size.increase")}
            decreaseLabel={t("section.size.decrease")}
            onCommit={(value) => resize("width", value)}
          />
          <NumberField
            label={t("section.size.height")}
            value={widget.height}
            min={8}
            max={100000}
            suffix={t("section.size.unit")}
            size="compact"
            disabled={locked}
            increaseLabel={t("section.size.increase")}
            decreaseLabel={t("section.size.decrease")}
            onCommit={(value) => resize("height", value)}
          />
        </div>
      </Disclosure>
    </section>
  );
}
