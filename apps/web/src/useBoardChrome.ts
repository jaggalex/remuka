import { useCallback, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import type { TranslationKey } from "./i18n";
import { roomLink } from "./identity";

/**
 * The topbar's own ephemeral state: the rename draft, the "copied" flash, the share
 * link and the inspector switch.
 *
 * None of it belongs in the document. Keeping it here means App composes the board and
 * the chrome does not have to grow App's state list.
 */
export function useBoardChrome({
  board,
  t,
  boardSlug,
}: {
  board: BoardDocument;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  boardSlug: string | null;
}) {
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  /** Escape cancels the rename; the flag survives until the blur that follows. */
  const titleCancelled = useRef(false);
  const [copied, setCopied] = useState(false);

  const renameBoard = useCallback(
    (value: string) => {
      board.setTitle(value.trim());
      setTitleDraft(null);
    },
    [board],
  );

  /**
   * The room address is the invitation (ADR-336). It carries no `select`, name or
   * language: the recipient brings their own (identity.ts, ADR-021). Computed on each
   * render so changing the address updates the same button without a reload.
   */
  const shareLink = boardSlug ? `${window.location.origin}${roomLink(boardSlug)}` : null;

  const [shareFallback, setShareFallback] = useState<string | null>(null);

  const copyShareLink = useCallback(async () => {
    if (!shareLink) return;
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard access can be denied; a field with the link is the fallback (ADR-118).
      setShareFallback(shareLink);
      setCopied(false);
    }
  }, [shareLink]);

  const [inspectorOpen, setInspectorOpen] = useState(() => {
    try {
      // ADR-197: a person with no stored choice starts with the inspector closed.
      return window.localStorage.getItem("remo.inspector") === "open";
    } catch {
      return false;
    }
  });

  const openInspector = useCallback(() => {
    setInspectorOpen(true);
    try {
      window.localStorage.setItem("remo.inspector", "open");
    } catch {
      // The panel is already open for this visit; persistence is a convenience.
    }
  }, []);

  const toggleInspector = useCallback(() => {
    setInspectorOpen((open) => {
      const next = !open;
      try {
        window.localStorage.setItem("remo.inspector", next ? "open" : "closed");
      } catch {
        // A private window may refuse storage; the panel still toggles for this visit.
      }
      return next;
    });
  }, []);

  /** Close without a second path: the bar's «⋯», Esc and another panel all use it. */
  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
    try {
      window.localStorage.setItem("remo.inspector", "closed");
    } catch {
      // Same as above: the panel still closes for this visit.
    }
  }, []);

  return {
    titleDraft,
    setTitleDraft,
    titleCancelled,
    renameBoard,
    copied,
    copyShareLink,
    shareFallback,
    closeShareFallback: () => setShareFallback(null),
    inspectorOpen,
    openInspector,
    closeInspector,
    setInspectorOpen,
    toggleInspector,
  };
}
