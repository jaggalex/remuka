import type { Widget } from "@remo/model";
import { Checkbox, Icon } from "@remo/ui";
import type { KeyboardEvent } from "react";
import type { ExportScope } from "./exportRender";
import { useI18n } from "./i18n";

/**
 * The export dialog's two radiogroups (ADR-071, ADR-337).
 *
 * Format and scope are one keyboard model: arrows move inside a group, Home/End jump
 * to its ends, and a disabled option is skipped because it is not rendered as a radio.
 * The deck scope is a fourth radio with a PDF-only format; it lives here so the dialog
 * stays a controller and the two groups cannot drift apart.
 */
export type ExportFormat = "png" | "pdf" | "backup";

function navigateChoices(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const choices = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled'),
  );
  const current = choices.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? choices.length - 1
        : (current + direction + choices.length) % choices.length;
  const next = choices[index]!;
  next.focus();
  if (!next.dataset.paid) next.click();
}

export function ExportFormatChoices({
  format,
  canExport,
  canBackup,
  deck,
  deckPages,
  pdfPlan,
  busy,
  onChoose,
}: {
  format: ExportFormat;
  canExport: boolean;
  canBackup: boolean;
  deck: boolean;
  deckPages: number;
  pdfPlan?: string;
  busy: boolean;
  onChoose: (format: ExportFormat) => void;
}) {
  const { t, count } = useI18n();
  const option = (value: ExportFormat, title: string, hint: string, enabled: boolean) => (
    <button
      type="button"
      role="radio"
      aria-checked={format === value}
      data-paid={(value === "pdf" && pdfPlan) || undefined}
      tabIndex={format === value ? 0 : -1}
      className={`export-choice${format === value ? " selected" : ""}`}
      data-export-busy={(enabled && busy) || undefined}
      disabled={!enabled || busy}
      onClick={() => onChoose(value)}
    >
      <span className="export-badge" aria-hidden={value === "backup"}>
        {value === "backup" ? "{ }" : value.toUpperCase()}
      </span>
      <strong>
        {title}
        {value === "pdf" && pdfPlan && <small className="paid-feature-plan">{pdfPlan}</small>}
      </strong>
      <span>{hint}</span>
      <span className="rm-choicecard-check export-format-check" aria-hidden="true">
        {format === value && <Icon name="check" size={12} />}
      </span>
    </button>
  );

  return (
    <div
      className="export-choices"
      role="radiogroup"
      onKeyDown={navigateChoices}
      aria-label={t("export.formatTitle")}
    >
      {/* The deck handout is PDF only: pictures and a room backup stay out of a page. */}
      {option(
        "png",
        t("export.format.png"),
        deck ? t("export.format.pngHintDeck") : t("export.format.pngHint"),
        canExport && !deck,
      )}
      {option(
        "pdf",
        deck ? t("export.format.pdfDeck") : t("export.format.pdf"),
        deck
          ? `${t("export.format.pdfDeckHint")}, ${count("pages", deckPages)}`
          : t("export.format.pdfHint"),
        canExport,
      )}
      {canBackup &&
        option(
          "backup",
          t("export.format.backup"),
          t("export.format.backupHint"),
          canBackup && !deck,
        )}
    </div>
  );
}

export function ExportScopeChoices({
  scope,
  selectedCount,
  frame,
  objectCount,
  objectTotal,
  deckSlides,
  deckFormat,
  includeComments,
  deckNote = true,
  busy,
  onChoose,
  onComments,
}: {
  scope: ExportScope | null;
  selectedCount: number;
  frame: Widget | null;
  /** Objects in the picture scope, for the "N objects" note. */
  objectCount: number;
  /** Objects in the room, for the whole-room hint. */
  objectTotal: number;
  deckSlides: number;
  deckFormat: string;
  includeComments: boolean;
  /** The deck body renders the rules line itself, after both sections. */
  deckNote?: boolean;
  busy: boolean;
  onChoose: (scope: ExportScope) => void;
  onComments: (checked: boolean) => void;
}) {
  const { t, count } = useI18n();
  const option = (
    value: ExportScope,
    title: string,
    hint: string,
    disabled: boolean,
    selected: boolean,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={selected ? 0 : -1}
      className={`export-choice${selected ? " selected" : ""}`}
      data-export-busy={(!disabled && busy) || undefined}
      disabled={disabled || busy}
      onClick={() => onChoose(value)}
    >
      <strong>{title}</strong>
      <span>{hint}</span>
    </button>
  );

  const deck = scope === "deck";
  return (
    <>
      <div
        className="export-choices export-scopes"
        role="radiogroup"
        onKeyDown={navigateChoices}
        aria-label={t("export.scopeTitle")}
      >
        {option(
          "selection",
          t("export.scope.selection"),
          selectedCount ? count("selected", selectedCount) : t("export.scope.selectionEmpty"),
          selectedCount === 0,
          scope === "selection",
        )}
        {option(
          "frame",
          t("export.scope.frame"),
          frame
            ? frame.title
              ? t("export.scope.frameTitle", { title: frame.title })
              : t("export.scope.frameHint")
            : t("export.scope.frameEmpty"),
          !frame,
          scope === "frame",
        )}
        {option(
          "board",
          t("export.scope.board"),
          count("objects", objectTotal),
          false,
          scope === "board",
        )}
        {option(
          "deck",
          t("export.scope.deck"),
          deckSlides ? `${count("slides", deckSlides)} · ${deckFormat}` : t("export.scope.deckEmpty"),
          // A zero-slide deck stays selectable: the dialog explains why it cannot run.
          false,
          scope === "deck",
        )}
      </div>
      {scope && scope !== "board" && !deck && (
        <p className="muted export-note">{count("objects", objectCount)}</p>
      )}
      {deck ? (
        deckNote ? <p className="muted export-note export-deck-note">{t("export.deckNote")}</p> : null
      ) : (
        <Checkbox
          className="export-comments"
          label={t("export.includeComments")}
          hint={t("export.commentsHint")}
          checked={includeComments}
          onChange={(event) => onComments(event.target.checked)}
        />
      )}
    </>
  );
}

/** «В колоде нет слайдов» plus the one action that fixes it (BUILD-BRIEF §11). */
function ExportDeckNotice() {
  const { t } = useI18n();
  return (
    <div className="export-deck-notice" role="status">
      <div className="export-deck-notice-head">
        <Icon name="info" size={16} />
        <strong>{t("export.deckNoSlides")}</strong>
      </div>
      <p className="export-deck-notice-body">{t("export.deckNoSlidesHint")}</p>
    </div>
  );
}

/**
 * The deck dialog's ready and no-slides body.
 *
 * Unlike the ordinary export, the deck keeps all four scopes visible, forces the PDF
 * format and hides the comment option: a handout has no pins. The format and scope
 * groups are the same components as the other scopes, so keyboard behaviour cannot drift.
 */
export function ExportDeckBody({
  format,
  canExport,
  canBackup,
  pdfPlan,
  deckPages,
  scope,
  selectedCount,
  frame,
  objectCount,
  objectTotal,
  deckSlides,
  deckFormat,
  includeComments,
  noSlides,
  onFormat,
  onScope,
  onComments,
}: {
  format: ExportFormat;
  canExport: boolean;
  canBackup: boolean;
  pdfPlan?: string;
  deckPages: number;
  scope: ExportScope | null;
  selectedCount: number;
  frame: Widget | null;
  objectCount: number;
  objectTotal: number;
  deckSlides: number;
  deckFormat: string;
  includeComments: boolean;
  noSlides: boolean;
  onFormat: (format: ExportFormat) => void;
  onScope: (scope: ExportScope) => void;
  onComments: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <section className="export-section">
        <h3>{t("export.formatTitle")}</h3>
        <ExportFormatChoices
          format={format}
          canExport={canExport}
          canBackup={canBackup}
          deck
          deckPages={deckPages}
          pdfPlan={pdfPlan}
          busy={false}
          onChoose={onFormat}
        />
      </section>
      <section className="export-section">
        <h3>{t("export.scopeTitle")}</h3>
        <ExportScopeChoices
          scope={scope}
          selectedCount={selectedCount}
          frame={frame}
          objectCount={objectCount}
          objectTotal={objectTotal}
          deckSlides={deckSlides}
          deckFormat={deckFormat}
          includeComments={includeComments}
          deckNote={false}
          busy={false}
          onChoose={onScope}
          onComments={onComments}
        />
      </section>
      <p className="export-note export-deck-rules">{t("export.deckNote")}</p>
      {noSlides && <ExportDeckNotice />}
    </>
  );
}

/**
 * The ordinary PNG/PDF/backup body.
 *
 * It stays the dialog it has always been: the deck offers itself as one more scope, but
 * until it is chosen the picture format, the backup note and the comment option are
 * untouched (ADR-071, ADR-301).
 */
export function ExportOrdinaryBody({
  format,
  canExport,
  canBackup,
  pdfPlan,
  deckPages,
  scope,
  selectedCount,
  frame,
  objectCount,
  objectTotal,
  deckSlides,
  deckFormat,
  includeComments,
  includeTours,
  onTours,
  busy,
  onFormat,
  onScope,
  onComments,
}: {
  format: ExportFormat;
  canExport: boolean;
  canBackup: boolean;
  pdfPlan?: string;
  deckPages: number;
  scope: ExportScope | null;
  selectedCount: number;
  frame: Widget | null;
  objectCount: number;
  objectTotal: number;
  deckSlides: number;
  deckFormat: string;
  includeComments: boolean;
  includeTours: boolean;
  onTours: (checked: boolean) => void;
  busy: boolean;
  onFormat: (format: ExportFormat) => void;
  onScope: (scope: ExportScope) => void;
  onComments: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <section className="export-section">
        <h3>{t("export.formatTitle")}</h3>
        <ExportFormatChoices
          format={format}
          canExport={canExport}
          canBackup={canBackup}
          deck={false}
          deckPages={deckPages}
          pdfPlan={pdfPlan}
          busy={busy}
          onChoose={onFormat}
        />
      </section>
      {format === "backup" ? (
        <section className="export-section">
          <p className="export-note export-backup-note">{t("export.backupWholeBoard")}</p>
          <Checkbox label={t("export.includeTours")} checked={includeTours} disabled={busy}
            onChange={event => onTours(event.target.checked)} />
        </section>
      ) : (
        <section className="export-section">
          <h3>{t("export.scopeTitle")}</h3>
          <ExportScopeChoices
            scope={scope}
            selectedCount={selectedCount}
            frame={frame}
            objectCount={objectCount}
            objectTotal={objectTotal}
            deckSlides={deckSlides}
            deckFormat={deckFormat}
            includeComments={includeComments}
            busy={busy}
            onChoose={onScope}
            onComments={onComments}
          />
        </section>
      )}
    </>
  );
}
