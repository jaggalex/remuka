import { backupFilename } from "./backupFormat";
import { ApiError, call } from "./apiCall";

/**
 * Restore a backup on the server (ADR-249 §5.3).
 *
 * A version 3 bundle carries the room's pictures; the server re-processes them into the
 * target organisation and rewrites every `fileId`, so this call replaces the document,
 * the files and the discussion in one request. Versions without `assets` keep the local
 * path, because there is nothing to upload. A version 4 bundle may replace
 * timed routes in the destination even if it only contains ordinary routes.
 */
export const backupApi = {
  downloadBackup: async (
    boardId: string,
    withoutImages = false,
    includeTours = true,
  ): Promise<{ blob: Blob; filename: string }> => {
    // `assets=none` is the "backup without images" of §9.9: same bundle, metadata only.
    const params = new URLSearchParams();
    if (withoutImages) params.set("assets", "none");
    if (!includeTours) params.set("tours", "none");
    const query = params.size ? "?" + params : "";
    const response = await fetch(`/api/boards/${encodeURIComponent(boardId)}/backup${query}`, {
      credentials: "same-origin",
    });
    if (response.ok && !includeTours && response.headers.get("X-Remo-Backup-Tours") !== "none") {
      throw new ApiError(409, "TOUR_OMISSION_UNAVAILABLE", "Backup server needs an update");
    }
    if (!response.ok) {
      const text = await response.text();
      let payload: Record<string, unknown> = {};
      try {
        payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        /* a proxy may answer with HTML; the status is still meaningful */
      }
      throw new ApiError(
        response.status,
        String(payload.error ?? "REQUEST_FAILED"),
        String(payload.message ?? "request failed"),
        payload,
      );
    }
    const filename = backupFilename(response.headers.get("content-disposition") ?? "");
    return { blob: await response.blob(), filename };
  },
  importBackup: (boardId: string, bundle: unknown) =>
    call<{ imported: { widgets: number; assets: number; placeholders: number } }>(
      `/boards/${encodeURIComponent(boardId)}/backup/import`,
      { method: "POST", body: bundle, headers: { "x-remo-tour-schema": "2" } },
    ),
};

export function backupImportError(failure: unknown) {
  const code = failure instanceof ApiError ? failure.code : "";
  if (code === "TOUR_TIMING_DISABLED") return "export.timingDisabled";
  if (code === "TOO_LARGE") return "export.importTooLarge";
  if (code === "BAD_TYPE") return "export.importBadImage";
  return "export.importFailed";
}
