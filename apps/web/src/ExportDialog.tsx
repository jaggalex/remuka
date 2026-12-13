import { brandName } from "@remo/brand";
import { DECK_THEME_BY_ID } from "@remo/deck";
import {
  type BoardDocument,
  loadBoard,
  presentationSlides,
  setWidgetDelta,
  slideLabel,
} from "@remo/doc";
import type { Board, KanbanState, Tag, TextDeltaOp, Widget } from "@remo/model";
import { Button, Dialog } from "@remo/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "./api";
import { type PlanLimitNotice, planLimitFrom } from "./apiBilling";
import {
  BackupError,
  type BoardBackup,
  backupToBoard,
  verifyBoardBackup,
} from "./backupFormat";
import { canvasPaletteFromTokens } from "./canvasPalette";
import { type BackupCommentThread, type CommentThread, commentsApi } from "./commentsApi";
import { buildDeckPdf, DeckPageError } from "./deck/deckExport";
import { deckFormatOf, deckThemeName, deckThemeOf, SLIDE_TYPE_NAMES } from "./deck/deckState";
import { deckPaintFor, deckPaintOrDefault } from "./deckPaint";
import {
  ExportDeckBody,
  type ExportFormat,
  ExportOrdinaryBody,
} from "./ExportChoices";
import { ExportDeckProgress } from "./ExportDeckProgress";
import {
  canStartExport,
  type ExportStatus,
  initialExportState,
} from "./exportDeckState";
import {
  buildPdfFromJpeg,
  canvasToBlob,
  type ExportScope,
  frameForSelection,
  preloadExportImages,
  renderScope,
  scopeWidgets,
} from "./exportRender";
import { useI18n } from "./i18n";
import { PlanNotice } from "./PlanNotice";
import type { BoardSettings } from "./settings";
import { useOrgBilling } from "./useOrgBilling";

type Format = ExportFormat;
type Status = ExportStatus;

interface PendingImport {
  filename: string;
  objects: number;
  /**
   * A version 3 backup with an `assets` section is restored by the server, which owns
   * the file pipeline and the `fileId` rewrite. Versions without it keep the client
   * path: there is nothing to upload, so the old mechanism is still the right one.
   */
  bundle?: BoardBackup;
  board?: Board;
  kanbanStates?: Record<string, KanbanState>;
  textDeltas?: Record<string, TextDeltaOp[]>;
  comments?: BackupCommentThread[];
}

/**
 * Export and backup (ADR-071).
 *
 * A backup is always the whole board. For PNG and PDF, the selected scope determines
 * what leaves the room. With no selection, the dialog starts on the whole room and
 * offers its only frame when there is exactly one (ADR-301).
 */
export function ExportDialog({
  open,
  boardId,
  boardTitle,
  orgId,
  board,
  widgets,
  kanbanStates,
  selectedIds,
  settings,
  canExport,
  canBackup,
  canImport,
  restoreRequest,
  deckExportRequest,
  onOpenBilling,
  onClose,
  onImported,
}: {
  open: boolean;
  boardId: string;
  boardTitle: string;
  orgId?: string | null;
  board: BoardDocument;
  widgets: Widget[];
  kanbanStates: Record<string, KanbanState>;
  selectedIds: readonly string[];
  settings: BoardSettings;
  canExport: boolean;
  canBackup: boolean;
  canImport: boolean;
  /**
   * Increments when the board menu asked for a restore: the dialog then opens on its
   * restore section. The separate `RestoreDialog` of ADR-122 is stage S3, so until then
   * one entry point leads here instead of two copies of the same verify-and-replace code.
   */
  restoreRequest?: number;
  /**
   * Increments when the deck panel's PDF button asked for the handout. The dialog
   * opens on the deck scope and the deck PDF format; a later open from the menu keeps
   * the ordinary default because the request has been consumed.
   */
  deckExportRequest?: number;
  /** A `402` offers the plan screen; the board owns the one organisation dialog. */
  onOpenBilling?: () => void;
  onClose: () => void;
  onImported: () => void;
}) {
  const { t, count, lang, productName, stage } = useI18n();
  const billing = useOrgBilling(orgId ?? null, open);
  const pdfPlan = billing.seed && !billing.seed.features.includes("export.pdf") ? billing.seed.featurePlans?.["export.pdf"] : undefined;
  const [scope, setScope] = useState<ExportScope | null>(null);
  const [format, setFormat] = useState<Format>("png");
  const [status, setStatus] = useState<Status>("idle");
  const [stageLabel, setStageLabel] = useState<"preparing" | "rendering" | "saving">("preparing");
  /** The page being painted, for the deck handout's "Page N of M" progress. */
  const [deckProgress, setDeckProgress] = useState<{ page: number; total: number } | null>(null);
  const activeExport = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState<PlanLimitNotice | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [includeComments, setIncludeComments] = useState(false);
  /** The room is over the 200 MiB backup limit: the offer, not a dead end (§5.3). */
  const [backupTooLarge, setBackupTooLarge] = useState(false);
  /** Pictures the export could not decode: a placeholder is in the picture (§6.1). */
  const [imageWarning, setImageWarning] = useState(0);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const importSection = useRef<HTMLDetailsElement | null>(null);
  const handledRestore = useRef(0);
  /** The last deck PDF request taken from the panel, so a later open is ordinary. */
  const handledDeckExport = useRef(0);

  const frame = useMemo(
    () => frameForSelection(widgets, selectedIds),
    [widgets, selectedIds],
  );
  /**
   * The deck order and format are read on every render, not memoised on the mutable
   * document: a theme or format write can change them without a new `widgets` array,
   * and the dialog must never hand out a stale deck.
   */
  const deckSlides = presentationSlides(board);
  const deckFormat = deckFormatOf(board);
  const deckThemeId = deckThemeOf(board);
  const deckTheme = deckThemeName(DECK_THEME_BY_ID[deckThemeId], lang);

  useEffect(() => {
    if (!open) return;
    // The deck panel's PDF button asks for the deck handout; the request is consumed
    // here so the next open from the room menu starts on the ordinary default.
    const wantsDeck =
      deckExportRequest != null && deckExportRequest !== handledDeckExport.current;
    if (wantsDeck) handledDeckExport.current = deckExportRequest;
    // A deck request stays a deck even with zero slides: the dialog then explains why
    // the PDF cannot run instead of falling back to a picture export (REPORT §3.3).
    const initial = initialExportState({
      deckRequested: wantsDeck && canExport,
      canExport,
      selectedCount: selectedIds.length,
    });
    setScope(initial.scope);
    setFormat(initial.format);
    setStatus("idle");
    setStageLabel("preparing");
    setDeckProgress(null);
    setError(null);
    setPlanLimit(null);
    setJobId(null);
    setPendingImport(null);
    setImportError(null);
    setImportBusy(false);
    setBackupTooLarge(false);
    setImageWarning(0);
    return () => activeExport.current?.abort();
    // The reset is about opening, not about every change while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A restore request scrolls to the one place that replaces the board.
  useEffect(() => {
    if (!open || !restoreRequest || restoreRequest === handledRestore.current || !canImport || !importSection.current) return;
    handledRestore.current = restoreRequest;
    importSection.current.open = true;
    importSection.current?.scrollIntoView({ block: "nearest" });
    importSection.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [canImport, open, restoreRequest]);

  const effectiveScope: ExportScope | null = format === "backup" ? "board" : scope;
  const deckScope = effectiveScope === "deck";
  const scoped = useMemo(
    () =>
      effectiveScope && effectiveScope !== "deck"
        ? scopeWidgets(widgets, selectedIds, effectiveScope)
        : [],
    [widgets, selectedIds, effectiveScope],
  );
  const objectCount =
    format === "backup"
      ? widgets.length
      : deckScope
        ? deckSlides.length
        : scoped.length;
  /** The deck handout is paid PDF; the client offers the plan instead of the run. */
  const deckPlanBlocked = deckScope && Boolean(pdfPlan);

  const canRun = canStartExport({
    status,
    format,
    canExport,
    canBackup,
    scope: effectiveScope,
    objectCount,
    planBlocked: deckPlanBlocked,
  });

  if (!open) return null;

  const failureText = (failure: unknown) => {
    const code = failure instanceof ApiError ? failure.code : "";
    if (code === "FORBIDDEN") return t("export.forbidden");
    if (code === "TOUR_TARGET_MISSING") return t("export.repairTours");
    if (failure instanceof Error && failure.message === "EMPTY_SCOPE") {
      return t("export.emptyScope");
    }
    if (failure instanceof Error && failure.message === "CANVAS_EMPTY") {
      return t("export.canvasFailed");
    }
    return t("export.failed");
  };

  /** The panel's slide name, with the same "type without a name" fallback it uses. */
  const slideDisplayName = (widget: Widget): string => {
    const label = slideLabel(widget);
    if (label !== widget.id) return label;
    return t("presentation.untitled", {
      type: t(SLIDE_TYPE_NAMES[widget.type] ?? "presentation.object"),
    });
  };

  const download = (blob: Blob, filename: string) => {    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // A revoked URL after a tick still lets the browser start the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const run = async (options: { withoutImages?: boolean } = {}) => {
    if (!canRun || !effectiveScope) return;
    setStatus("running");
    setError(null);
    setPlanLimit(null);
    setBackupTooLarge(false);
    setImageWarning(0);
    const operation = new AbortController();
    activeExport.current = operation;
    setStageLabel("preparing");
    setDeckProgress(null);
    try {
      if (format === "backup") {
        // A room over 200 MiB is offered the same backup without pictures (§5.3): the
        // assets keep their metadata and lose their bytes.
        const result = await api.downloadBackup(boardId, options.withoutImages === true);
        operation.signal.throwIfAborted();
        download(result.blob, result.filename);
        setStatus("done");
        return;
      }

      let currentJob = jobId;
      if (!currentJob) {
        const created = await api.createExportJob(boardId, {
          scope: effectiveScope,
          // A deck is a PDF by definition (ADR-337); the server rejects the pair too.
          format: effectiveScope === "deck" ? "pdf" : format,
          objectCount,
        });
        operation.signal.throwIfAborted();
        currentJob = created.jobId;
        setJobId(currentJob);
      }
      setStageLabel("rendering");

      await document.fonts?.ready;
      const palette = canvasPaletteFromTokens();
      const theme = {
        fontFamily: settings.text.fontFamily,
        fontCap: settings.notes.fontCap,
        shapeStrokeWidth: settings.shapes.strokeWidth,
        cardPlaceholder: t("kanban.cardPlaceholder"),
        kanbanTitle: t("canvas.kanbanPlate"),
        timerExpired: t("facilitation.timer.timeUp"),
        stickerBackLabel: t("sticky.backSide"),
        imageUnavailable: t("canvas.imageUnavailable"),
        cardStatus: {
          todo: t("card.status.todo"),
          in_progress: t("card.status.in_progress"),
          done: t("card.status.done"),
        },
        palette,
        // The same card faces as on screen, tags included (ADR-106).
        tags: new Map(
          Object.values(board.tags.toJSON() as Record<string, Tag>).map((tag) => [tag.id, tag]),
        ),
      };

      if (effectiveScope === "deck") {
        // The handout is one page per slide, built and saved in this tab (ADR-337).
        const result = await buildDeckPdf({
          board,
          widgets,
          kanbanStates,
          format: deckFormat,
          settings,
          theme,
          // A room that never chose a theme still hands out the default deck paper.
          deck: deckPaintOrDefault(board),
          creator: brandName({ locale: "en", productName }),
          watermark: stage ? t("stage.watermark") : null,
          signal: operation.signal,
          onPage: (page, total) => setDeckProgress({ page, total }),
        });
        operation.signal.throwIfAborted();
        setDeckProgress(null);
        setStageLabel("saving");
        await api.completeExportJob(boardId, currentJob, result.blob.size);
        operation.signal.throwIfAborted();
        download(result.blob, filenameFor(boardTitle, "pdf"));
        if (result.failedImages > 0) setImageWarning(result.failedImages);
        setStatus("done");
        setJobId(null);
        return;
      }

      let comments: CommentThread[] = [];
      if (includeComments) {
        // The discussion is a server read; a failure must not block the picture.
        comments = await commentsApi.list(boardId).then((result) => result.threads).catch(() => []);
      }
      // Pictures are decoded before the synchronous render; one that does not arrive
      // in time becomes a placeholder rather than an empty hole (§6.1).
      const images = await preloadExportImages({
        widgets,
        kanbanStates,
        selectedIds,
        scope: effectiveScope,
      });
      operation.signal.throwIfAborted();
      const rendered = renderScope({
        widgets,
        kanbanStates,
        selectedIds,
        scope: effectiveScope,
        settings,
        comments,
        includeComments,
        commentsTitle: t("export.commentsTitle"),
        commentPointLabel: t("export.commentsPoint"),
        theme,
        deck: deckPaintFor(board),
        image: images.image,
        imageUnavailable: images.unavailable,
        // One painter marks both PNG and PDF, because the PDF is built from this canvas.
        watermark: stage ? t("stage.watermark") : null,
      });
      if (!rendered) throw new Error("EMPTY_SCOPE");

      if (format === "png") {
        const blob = await canvasToBlob(rendered.canvas, "image/png");
        operation.signal.throwIfAborted();
        setStageLabel("saving");
        await api.completeExportJob(boardId, currentJob, blob.size);
        operation.signal.throwIfAborted();
        download(blob, filenameFor(boardTitle, "png"));
      } else {
        const jpeg = await canvasToBlob(rendered.canvas, "image/jpeg", 0.92);
        const bytes = new Uint8Array(await jpeg.arrayBuffer());
        const pdf = buildPdfFromJpeg(
          bytes,
          rendered.width,
          rendered.height,
          brandName({ locale: "en", productName }),
        );
        operation.signal.throwIfAborted();
        setStageLabel("saving");
        await api.completeExportJob(boardId, currentJob, pdf.size);
        operation.signal.throwIfAborted();
        download(pdf, filenameFor(boardTitle, "pdf"));
      }
      // A picture that did not arrive in 15 s is in the file as a placeholder; saying so
      // beats letting the person discover it later (§6.1).
      if (images.failed > 0) setImageWarning(images.failed);
      setStatus("done");
      setJobId(null);
    } catch (failure) {
      if (operation.signal.aborted) return;
      // A page that failed names its slide: "something went wrong" would hide which
      // one to fix, and the dialog stays open so the person can retry (ADR-337).
      if (failure instanceof DeckPageError) {
        const widget = widgets.find((candidate) => candidate.id === failure.slideId);
        setError(
          t("export.deckPageFailed", {
            page: failure.page,
            slide: widget ? slideDisplayName(widget) : failure.slideId,
          }),
        );
        setStatus("error");
        return;
      }
      // The job id stays, so "retry" resumes the same audited request instead of
      // creating a second `export.requested` for one click. A plan refusal is shown as
      // an offer to change the plan, not as a broken export.
      const notice = planLimitFrom(failure);
      if (notice) {
        setPlanLimit(notice);
        setStatus("idle");
        return;
      }
      // The 200 MiB ceiling is not an error the person can fix by retrying: it is an
      // offer of the backup without pictures (§5.3, §9.9).
      if (failure instanceof ApiError && failure.code === "BACKUP_TOO_LARGE") {
        setBackupTooLarge(true);
        setStatus("idle");
        return;
      }
      setError(failureText(failure));
      setStatus("error");
    }
  };

  const chooseFile = async (file: File) => {
    setImportError(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const bundle = await verifyBoardBackup(parsed);
      const { board: model, kanbanStates: states, textDeltas, comments } = backupToBoard(bundle);
      // `assets` present (even empty) is the version 3 or 4 shape: the server restores it.
      const server = Array.isArray(bundle.assets);
      setPendingImport({
        filename: file.name,
        objects: model.widgets.length,
        ...(server
          ? { bundle }
          : {
              board: model,
              kanbanStates: states,
              textDeltas,
              comments: comments as BackupCommentThread[],
            }),
      });
    } catch (failure) {
      setPendingImport(null);
      if (failure instanceof BackupError) {
        setImportError(
          failure.code === "NOT_A_BACKUP"
            ? t("export.importWrongFormat")
            : failure.code === "VERSION"
              ? t("export.importVersion")
              : failure.code === "CHECKSUM"
                ? t("export.importChecksum")
                : t("export.importShape"),
        );
        return;
      }
      setImportError(t("export.importWrongFormat"));
    }
  };

  const importFailureText = (failure: unknown) => {
    const code = failure instanceof ApiError ? failure.code : "";
    if (code === "TOO_LARGE") return t("export.importTooLarge");
    if (code === "BAD_TYPE") return t("export.importBadImage");
    return t("export.importFailed");
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    setImportBusy(true);
    setImportError(null);

    if (pendingImport.bundle) {
      // Pictures are not document state: the server stores their bytes, rewrites every
      // `fileId`, applies the document and restores the discussion in one request.
      try {
        await api.importBackup(boardId, pendingImport.bundle);
      } catch (failure) {
        const notice = planLimitFrom(failure);
        if (notice) setPlanLimit(notice);
        setImportError(importFailureText(failure));
        setImportBusy(false);
        return;
      }
      setPendingImport(null);
      setImportBusy(false);
      onImported();
      return;
    }

    // A version 1 or 2 backup has no `assets` section and therefore no bytes: the local
    // replacement is still the whole operation.
    loadBoard(board, pendingImport.board!, pendingImport.kanbanStates!);
    for (const [id, delta] of Object.entries(pendingImport.textDeltas ?? {})) {
      setWidgetDelta(board, id, delta);
    }
    board.undo.clear();
    try {
      // The discussion is a server-side sibling of the document (ADR-104 amendment),
      // so replacing the board must replace it too; an empty backup clears it.
      await commentsApi.restore(boardId, pendingImport.comments ?? []);
    } catch (failure) {
      setImportError(failure instanceof Error ? failure.message : String(failure));
      setImportBusy(false);
      return;
    }
    setPendingImport(null);
    setImportBusy(false);
    onImported();
  };

  /** A PDF click without the plan offers the plan instead of starting a doomed job. */
  const chooseFormat = (value: Format) => {
    if (value === "pdf" && pdfPlan) {
      setPlanLimit({ kind: "feature", feature: "export.pdf", plan: billing.seed?.plan });
      return;
    }
    setFormat(value);
  };

  /**
   * The deck scope is a PDF-only handout (ADR-337). Choosing it also chooses the
   * handout format, hides comments and, without the plan, offers the plan once instead
   * of letting the run fail on the server.
   */
  const chooseScope = (value: ExportScope) => {
    setScope(value);
    if (value !== "deck") return;
    setFormat("pdf");
    setIncludeComments(false);
    if (pdfPlan) {
      setPlanLimit({ kind: "feature", feature: "export.pdf", plan: billing.seed?.plan });
    }
  };

  const statusLabel = status === "running"
    ? deckProgress
      ? t("export.pageOf", { page: deckProgress.page, total: deckProgress.total })
      : t(`export.${stageLabel}`)
    : status === "done" ? t("export.done") : t("export.failed");
  const close = () => {
    activeExport.current?.abort();
    onClose();
  };

  return (
    <Dialog
      title={t("export.title")}
      description={t("export.intro")}
      className={
        deckScope
          ? `export-sheet export-sheet-deck${status === "running" ? " export-sheet-deck-progress" : ""}`
          : format === "png" && status === "idle"
            ? "export-sheet export-sheet-png"
            : "export-sheet"
      }
      size="md"
      onClose={close}
    >
      <section className="dialog-stack export-dialog">
        {deckScope ? (
          status === "running" ? (
            <ExportDeckProgress
              progress={deckProgress}
              total={deckSlides.length}
              format={deckFormat}
              theme={deckTheme}
              phase={stageLabel}
              board={board}
              widgets={widgets}
              kanbanStates={kanbanStates}
              themeId={deckThemeId}
            />
          ) : (
            <ExportDeckBody
              format={format}
              canExport={canExport}
              canBackup={canBackup}
              pdfPlan={pdfPlan}
              deckPages={deckSlides.length}
              scope={effectiveScope}
              selectedCount={selectedIds.length}
              frame={frame}
              objectCount={objectCount}
              objectTotal={widgets.length}
              deckSlides={deckSlides.length}
              deckFormat={deckFormat}
              includeComments={includeComments}
              noSlides={deckSlides.length === 0}
              onFormat={chooseFormat}
              onScope={chooseScope}
              onComments={setIncludeComments}
            />
          )
        ) : (
          <ExportOrdinaryBody
            format={format}
            canExport={canExport}
            canBackup={canBackup}
            pdfPlan={pdfPlan}
            deckPages={deckSlides.length}
            scope={effectiveScope}
            selectedCount={selectedIds.length}
            frame={frame}
            objectCount={objectCount}
            objectTotal={widgets.length}
            deckSlides={deckSlides.length}
            deckFormat={deckFormat}
            includeComments={includeComments}
            busy={status === "running"}
            onFormat={chooseFormat}
            onScope={chooseScope}
            onComments={setIncludeComments}
          />
        )}

        {status !== "idle" && !(deckScope && status === "running") && (
          <div className={`export-status ${status}`} aria-live="polite">
            <div className="export-status-caption">
              <span>{statusLabel}</span>
              {status === "running" && <span>{t("export.unchanged")}</span>}
            </div>
            {status === "running" && (
              <>
                <progress
                  className="rm-visually-hidden"
                  aria-label={statusLabel}
                  {...(deckProgress
                    ? { value: deckProgress.page, max: deckProgress.total }
                    : {})}
                />
                <div className={`export-progress${deckProgress ? " is-page" : ""}`} aria-hidden="true">
                  {deckProgress && (
                    <span
                      className="export-progress-page"
                      style={{
                        width: `${Math.round(
                          (deckProgress.page / Math.max(1, deckProgress.total)) * 100,
                        )}%`,
                      }}
                    />
                  )}
                </div>
              </>
            )}
          </div>
        )}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        {backupTooLarge && format === "backup" && (
          <div className="export-warning" role="alert">
            <span>{t("export.backupTooLarge")}</span>
            <Button
              size="compact"
              onClick={() => void run({ withoutImages: true })}
              disabled={status === "running"}
            >
              {t("export.backupWithoutImages")}
            </Button>
          </div>
        )}
        {imageWarning > 0 && (
          <p className="export-warning" role="status">
            {t("export.imagesFailed", { count: count("images", imageWarning) })}
          </p>
        )}
        {planLimit && (
          <PlanNotice
            orgId={orgId}
            notice={planLimit}
            onSeePlans={onOpenBilling}
            onDismiss={() => setPlanLimit(null)}
          />
        )}

        <footer className="export-actions">
          <Button onClick={close}>
            {t("export.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void run()}
            disabled={!canRun}
          >
            {status === "error"
              ? t("export.retry")
              : status === "running"
                ? deckScope
                  ? t(`export.download.${format}`)
                  : t("export.running")
                : t(`export.download.${format}`)}
          </Button>
        </footer>

        {canImport && !deckScope && (
          <details className="export-import" ref={importSection}>
            <summary>{t("export.importTitle")} <span aria-hidden="true">›</span></summary>
            <div className="export-restore-content">
            <p className="muted">{t("export.importHint")}</p>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void chooseFile(file);
              }}
            />
            {!pendingImport ? (
              <Button
                onClick={() => fileInput.current?.click()}
                disabled={importBusy || status === "running"}
              >
                {t("export.importChoose")}
              </Button>
            ) : (
              <div className="export-import-confirm">
                <p className="auth-error" role="alert">
                  {t("export.importConfirm", {
                    name: pendingImport.filename,
                    count: pendingImport.objects,
                  })}{" "}
                  {t(pendingImport.bundle?.tours ? "export.replaceTours" : "export.keepTours")}
                </p>
                <div className="export-actions">
                  <Button
                    onClick={() => setPendingImport(null)}
                    disabled={importBusy}
                  >
                    {t("export.cancel")}
                  </Button>
                  <Button
                    variant="danger"
                    onClick={confirmImport}
                    disabled={importBusy}>
                    {t("export.importReplace")}
                  </Button>
                </div>
              </div>
            )}
            {importError && (
              <p className="auth-error" role="alert">
                {importError}
              </p>
            )}
            </div>
          </details>
        )}
      </section>
    </Dialog>
  );
}

/** The same slug the server uses, so a downloaded file is recognizable. */
function filenameFor(title: string, extension: "png" | "pdf"): string {
  const slug =
    String(title || "room")
      .toLowerCase()
      .replace(/[^a-z0-9а-яё]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "room";
  return `${slug}.${extension}`;
}
