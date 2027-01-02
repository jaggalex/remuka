import { useCallback, useEffect, useRef } from "react";
import type { Camera } from "@remo/canvas";
import type { CameraSource } from "./cameraStore";
import type { Widget } from "@remo/model";
import { writeClipboard } from "./clipboard";
import { currentRoom, currentSlug, roomLink } from "./identity";
import { api } from "./api";
import type { TranslationKey } from "./i18n";

/**
 * Board-level navigation: switching rooms, the `?select=` jump, and copying an
 * object link (ADR-103).
 *
 * Kept out of App because it is URL and clipboard work, not board state, and App is
 * already at the size where one more concern would be the wrong place for it.
 */
export function useBoardNavigation({
  widgets,
  settled,
  setSelectedIds,
  setCamera,
  notify,
  t,
}: {
  widgets: readonly Widget[];
  /** The room has arrived, or there is no connection to wait for. */
  settled: boolean;
  setSelectedIds: (ids: string[]) => void;
  setCamera: (update: (current: Camera) => Camera, source: CameraSource) => void;
  notify: (message: string) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}) {
  /**
   * Open a board from the read panel.
   *
   * The room is part of the URL, so switching boards is a navigation: the sync
   * provider reconnects to the other room and the document reloads from it. A widget
   * id focuses the object the search matched; `template` seeds a newly created board.
   */
  const openBoard = useCallback(
    async (boardId: string, widgetId?: string, template?: string, name?: string) => {
      // Cross-room navigation needs the target's address. The current room already
      // knows it; another room is asked once through the same access decision the
      // target will use (ADR-336).
      let slug = boardId === currentRoom() ? currentSlug() : null;
      if (!slug) {
        const resolved = await api.access(boardId).catch(() => null);
        slug = resolved?.board?.slug ?? null;
      }
      if (!slug) return;
      const params = new URLSearchParams();
      if (widgetId) params.set("select", widgetId);
      if (template) params.set("template", template);
      // A newly created board carries its name for the one seeding pass; the
      // document title is not yet writable before sync (ADR-100).
      if (name) params.set("name", name);
      const query = params.toString();
      window.location.assign(`${roomLink(slug)}${query ? `?${query}` : ""}`);
    },
    [],
  );

  // A `?select=` jump selects the matched widget and frames it once, then leaves the
  // URL. Re-applying it on every document change would steal selection and camera from
  // the person for the rest of the session. The objects can be here a moment before the room
  // has arrived; the jump follows its fit and keeps the zoom of it (ADR-380).
  const appliedSelect = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("select");
    if (!settled || !wanted || appliedSelect.current === wanted) return;
    const widget = widgets.find((candidate) => candidate.id === wanted);
    if (!widget) return;
    appliedSelect.current = wanted;
    setSelectedIds([widget.id]);
    setCamera((current) => ({ ...current, x: widget.x, y: widget.y }), "jump");
    params.delete("select");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  }, [setCamera, setSelectedIds, settled, widgets]);

  /**
   * Copy a link to one object.
   *
   * The internal link is the same URL the product already understands: room plus
   * `select`. It never carries an invitation or a link token, so copying it cannot
   * widen access (ADR-103).
   */
  const copyObjectLink = useCallback(
    async (widgetId: string) => {
      if (!widgetId) return;
      const url = new URL(window.location.href);
      url.search = "";
      // The page is already at `/r/<slug>` (ADR-336); the object link only adds `select`.
      url.searchParams.set("select", widgetId);
      const copied = await writeClipboard(url.toString());
      notify(copied ? t("link.copied") : t("link.copyFailed"));
    },
    [notify, t],
  );

  /**
   * Bring one object into view from a list that is not the board (ADR-117).
   *
   * A voting session keeps objects that are off screen; «Показать на доске» selects the
   * object and centres the camera, so the answer to "where is it?" is the object itself
   * rather than another description of it. Closing the panel belongs to the caller.
   */
  const revealWidget = useCallback(
    (widgetId: string) => {
      const widget = widgets.find((candidate) => candidate.id === widgetId);
      if (!widget) return;
      setSelectedIds([widget.id]);
      setCamera((current) => ({ ...current, x: widget.x, y: widget.y }), "jump");
    },
    [setCamera, setSelectedIds, widgets],
  );

  return { openBoard, copyObjectLink, revealWidget };
}
