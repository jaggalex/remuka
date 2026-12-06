import { call } from "./apiCall";

/**
 * The public room address (ADR-336).
 *
 * The address entry, its password step and the owner's change are one surface; they
 * live together rather than inside the already large accounts API.
 */
export const roomAddressApi = {
  /** The public address entry; it returns the id only after the room's access decision. */
  resolveRoom: (slug: string) =>
    call<{ room: { id: string; title: string; slug: string } }>(
      `/rooms/${encodeURIComponent(slug)}`,
    ),
  unlockRoom: (slug: string, password: string) =>
    call<{ ok: true }>(`/rooms/${encodeURIComponent(slug)}/link/unlock`, {
      method: "POST",
      body: { password },
    }),
  claimRoom: (slug: string) =>
    call<{ board: { id: string; title: string } }>(
      `/rooms/${encodeURIComponent(slug)}/claim`,
      { method: "POST", body: {} },
    ),
  changeAddress: (boardId: string, slug: string) =>
    call<{ address: { slug: string; url: string } }>(
      `/boards/${encodeURIComponent(boardId)}/address`,
      { method: "PUT", body: { slug } },
    ),
};
