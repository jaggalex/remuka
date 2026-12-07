import type { ExportFormat } from "./ExportChoices";
import type { ExportScope } from "./exportRender";

/**
 * The export dialog's deck state (ADR-337, BUILD-BRIEF §11).
 *
 * A deck handout is a PDF by definition, and the deck panel's request must open that
 * format even when the deck has no slides: the dialog then explains what is missing
 * instead of silently becoming a picture export (REPORT §3.3, §5).
 */
export type ExportStatus = "idle" | "running" | "done" | "error";

export interface ExportStartInput {
  /** The deck panel asked for the handout. */
  deckRequested: boolean;
  canExport: boolean;
  selectedCount: number;
}

/**
 * The state the dialog opens on.
 *
 * `deckRequested` is enough by itself: a zero-slide deck still opens the deck state so
 * the person sees «В колоде нет слайдов», not the generic picture dialog.
 */
export function initialExportState(input: ExportStartInput): {
  scope: ExportScope;
  format: ExportFormat;
} {
  const deck = input.deckRequested && input.canExport;
  return {
    scope: deck ? "deck" : input.selectedCount ? "selection" : "board",
    format: input.canExport ? (deck ? "pdf" : "png") : "backup",
  };
}

export interface ExportStartGuard {
  status: ExportStatus;
  format: ExportFormat;
  canExport: boolean;
  canBackup: boolean;
  scope: ExportScope | null;
  objectCount: number;
  planBlocked: boolean;
}

/** Whether the primary action makes a file; the deck's zero-slide state is a disabled action. */
export function canStartExport(input: ExportStartGuard): boolean {
  return (
    input.status !== "running" &&
    (input.format === "backup" ? input.canBackup : input.canExport) &&
    Boolean(input.scope) &&
    input.objectCount > 0 &&
    !input.planBlocked
  );
}

export interface DeckProgress {
  /** One-based page currently being painted. */
  page: number;
  total: number;
}

/**
 * The page the progress surface talks about.
 *
 * Before the first page callback there is no progress yet; the copy still has to name
 * page 1 of the real total, so the fallback is the deck's slide count. Values are
 * clamped to the deck, because a stale callback must never draw outside the ribbon.
 */
export function deckProgressPosition(
  progress: DeckProgress | null,
  fallbackTotal: number,
): { page: number; total: number; ratio: number } {
  const total = Math.max(1, Math.floor(progress?.total ?? fallbackTotal));
  const page = Math.min(total, Math.max(1, Math.floor(progress?.page ?? 1)));
  return { page, total, ratio: page / total };
}

export interface DeckRibbonPage {
  page: number;
  active: boolean;
  done: boolean;
}

/** One rectangle per page with the page being painted marked. */
export function deckRibbon(total: number, active: number): DeckRibbonPage[] {
  const count = Math.max(0, Math.floor(total));
  const current = Math.min(count, Math.max(1, Math.floor(active)));
  return Array.from({ length: count }, (_, index) => {
    const page = index + 1;
    return { page, active: page === current, done: page < current };
  });
}
