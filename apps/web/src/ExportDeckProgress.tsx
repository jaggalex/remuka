import { useMemo } from "react";
import type { DeckFormatId } from "@remo/deck";
import type { BoardDocument } from "@remo/doc";
import type { KanbanState, Widget } from "@remo/model";
import { DeckThumb, deckThumbScene } from "./deck/DeckThumb";
import { planDeckPages } from "./deck/deckExport";
import { type DeckProgress, deckProgressPosition, deckRibbon } from "./exportDeckState";
import { useI18n } from "./i18n";

/**
 * The deck handout's progress body (BUILD-BRIEF §11).
 *
 * A deck build takes one page per slide in this tab, so the surface names the page being
 * painted, shows the real fraction and gives a page ribbon instead of the format and
 * scope the person already chose. The PDF is not assembled in the background: the
 * explainer says so, and Cancel remains available until the file exists.
 */
export function ExportDeckProgress({
  progress,
  total,
  format,
  theme,
  phase,
  board,
  widgets,
  kanbanStates,
  themeId,
}: {
  progress: DeckProgress | null;
  total: number;
  format: DeckFormatId;
  theme: string;
  phase: "preparing" | "rendering" | "saving";
  board: BoardDocument;
  widgets: readonly Widget[];
  kanbanStates: Record<string, KanbanState>;
  themeId: string;
}) {
  const { t, count } = useI18n();
  // The same plan the run paints, so a skipped or missing slide cannot shift the
  // ribbon previews by one. The thumbnails are the panel's own painter (ADR-337 §7).
  const pageIds = useMemo(
    () => planDeckPages(board, widgets, kanbanStates).map((plan) => plan.slideId),
    [board, kanbanStates, widgets],
  );
  const scene = useMemo(
    () => (pageIds.length ? deckThumbScene(board, widgets, pageIds, format, themeId) : null),
    [board, format, pageIds, themeId, widgets],
  );
  // Once every page is painted the file is still being assembled; keep the ribbon at
  // the last page and say what is actually happening instead of rewinding to page 1.
  const saving = phase === "saving";
  const position = deckProgressPosition(saving ? { page: total, total } : progress, total);
  const pages = deckRibbon(position.total, position.page);
  const label = saving
    ? t("export.saving")
    : t("export.deckPreparingPage", {
        page: position.page,
        total: position.total,
      });
  const ratio = format === "4:3" ? "4 / 3" : "16 / 9";
  return (
    <div className="export-deck-progress">
      <p className="export-deck-progress-status" aria-live="polite">
        {label}
      </p>
      <div
        className="export-deck-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={position.total}
        aria-valuenow={position.page}
      >
        <span
          className="export-deck-bar"
          style={{ width: `${Math.round(position.ratio * 1000) / 10}%` }}
        />
      </div>
      <div className="export-deck-ribbon" aria-hidden="true">
        {pages.map((page) => {
          const slideId = pageIds[page.page - 1];
          return (
            <span
              key={page.page}
              className={`export-deck-page${page.active ? " is-active" : ""}${page.done ? " is-done" : ""}`}
              style={{ aspectRatio: ratio }}
            >
              {scene && slideId && (
                <DeckThumb
                  board={board}
                  widgets={widgets}
                  scene={scene}
                  slideId={slideId}
                  format={format}
                />
              )}
            </span>
          );
        })}
      </div>
      <p className="export-deck-progress-hint">
        {t("export.deckProgressHint", {
          slides: count("slides", position.total),
          format,
          theme,
        })}
      </p>
    </div>
  );
}
