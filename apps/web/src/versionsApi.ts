/**
 * The room-version endpoints of ADR-333, in one place.
 *
 * Versions are session routes: the browser's httpOnly cookie is the session, and `call`
 * echoes the CSRF cookie on every mutation. Integration tokens are not widened to them.
 */
import { ApiError, call } from "./apiCall";

export interface VersionSummary {
  id: string;
  name: string;
  /** ISO moment the snapshot was taken. */
  createdAt: string;
  authorName: string;
  /** The author's account id: a row offers Delete only to the person who saved it. */
  authorId?: string;
  frameCount: number;
}

export interface VersionList {
  versions: VersionSummary[];
  /** The room's «Вести версии комнаты» flag; it gates saving, not reading. */
  enabled: boolean;
  canSave: boolean;
  canCreateRoom: boolean;
}

export interface VersionRoom {
  id: string;
  title: string;
  /** The new room's public address; the server assigns one at creation (ADR-336). */
  slug?: string | null;
}

const base = (boardId: string) => `/boards/${encodeURIComponent(boardId)}/versions`;

const versionPath = (boardId: string, versionId: string) =>
  `${base(boardId)}/${encodeURIComponent(versionId)}`;

export const versionsApi = {
  list(boardId: string): Promise<VersionList> {
    return call<VersionList>(base(boardId));
  },

  get(boardId: string, versionId: string): Promise<{ version: VersionSummary }> {
    return call<{ version: VersionSummary }>(versionPath(boardId, versionId));
  },

  save(boardId: string, name: string): Promise<{ version: VersionSummary }> {
    return call<{ version: VersionSummary }>(base(boardId), { method: "POST", body: { name } });
  },

  /**
   * The snapshot's Yjs state as bytes.
   *
   * Not through `call`: the response is binary, so the JSON helper does not apply. The
   * read needs no CSRF token; a refusal is reported with the same `ApiError` shape so the
   * caller has one failure type to handle.
   */
  async state(boardId: string, versionId: string): Promise<Uint8Array> {
    const response = await fetch(`/api${versionPath(boardId, versionId)}/state`, {
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw new ApiError(response.status, "REQUEST_FAILED", "request failed");
    }
    return new Uint8Array(await response.arrayBuffer());
  },

  remove(boardId: string, versionId: string): Promise<{ ok: true }> {
    return call<{ ok: true }>(versionPath(boardId, versionId), { method: "DELETE" });
  },

  /**
   * A new room that starts from the snapshot — the existing copy path (ADR-083, ADR-333).
   * The idempotency key makes a retry return the room the first attempt created.
   */
  duplicate(
    boardId: string,
    versionId: string,
    options: { name: string; idempotencyKey: string },
  ): Promise<{ board: VersionRoom }> {
    return call<{ board: VersionRoom }>(`${versionPath(boardId, versionId)}/duplicate`, {
      method: "POST",
      body: { name: options.name },
      headers: { "Idempotency-Key": options.idempotencyKey },
    });
  },

  /**
   * An export job for the snapshot. Rendering happens in the browser; the job is the
   * audited request and the same completion route as a live-room export.
   */
  exportJob(
    boardId: string,
    versionId: string,
    body: { format: "png" | "pdf"; scope: "board"; objectCount: number },
  ): Promise<{ job: { id: string } }> {
    return call<{ job: { id: string } }>(`${versionPath(boardId, versionId)}/export`, {
      method: "POST",
      body,
    });
  },

  setEnabled(boardId: string, enabled: boolean): Promise<{ enabled: boolean }> {
    return call<{ enabled: boolean }>(`/boards/${encodeURIComponent(boardId)}/versions-settings`, {
      method: "PATCH",
      body: { enabled },
    });
  },
};
