/**
 * The public entry to a room, keyed by its address (ADR-336).
 *
 * This module is a lookup, not a second access model: it resolves the address to the
 * board and then calls the same `accessForBoard` the rest of the product uses. The board
 * id is returned only to a viewer who was admitted, so a guessable address cannot
 * disclose a title-derived id.
 */
import { accessForBoard, fail, json, linkUnlockToken } from "./iam-http.mjs";
import { claimUnclaimedBoard, unlockBoardLink } from "./iam-api-boards.mjs";

export async function handleRoomAddressRoutes(ctx) {
  const { request, response, store, method, parts, user, audit, ip, requireUser, onAclChanged } =
    ctx;
  if (parts[0] !== "rooms" || !parts[1]) return false;

  const slug = parts[1];
  const lookup = await store.boardAddressLookup(slug);
  if (!lookup) return fail(response, 404, "ROOM_NOT_FOUND", "not found"), true;
  const boardId = lookup.board_id;
  const board = await store.getIamBoard(boardId);
  if (!board) return fail(response, 404, "ROOM_NOT_FOUND", "not found"), true;

  if (parts[2] === "link" && parts[3] === "unlock" && method === "POST") {
    return unlockBoardLink({ request, response, store, boardId, ip });
  }
  if (parts[2] === "claim" && parts.length === 3 && method === "POST") {
    return claimUnclaimedBoard({
      request,
      response,
      store,
      board,
      boardId,
      audit,
      onAclChanged,
      requireUser,
    });
  }
  if (parts.length !== 2 || method !== "GET") {
    return fail(response, 404, "ROOM_NOT_FOUND", "not found"), true;
  }

  // An unowned room is claimable, not readable (ADR-174). The claim screen needs to know
  // that; it does not need the id, because the claim route is keyed by the address too.
  if (!board.owner_id) {
    const me = requireUser();
    if (!me) return true;
    return fail(response, 403, "UNCLAIMED", "this room has no owner"), true;
  }

  const resolved = await accessForBoard({
    store,
    boardId,
    userId: user?.id ?? null,
    unlockToken: linkUnlockToken(request),
  });
  if (resolved?.access?.reason === "ORG_SUSPENDED") {
    return fail(
      response,
      403,
      "ORG_SUSPENDED",
      "this organisation is suspended; the administrator can export its rooms",
    ), true;
  }
  if (resolved?.passwordRequired) {
    return fail(response, 401, "PASSWORD_REQUIRED", "this link needs a password"), true;
  }
  if (resolved?.linkInactive) {
    return fail(response, 404, "LINK_INACTIVE", "this link is not active"), true;
  }
  if (!resolved?.access?.allowed) {
    // A signed-in stranger learns nothing; an anonymous visitor is offered a sign-in.
    const me = requireUser();
    if (!me) return true;
    return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
  }

  json(
    response,
    200,
    { room: { id: board.id, title: board.title, slug } },
    { "Cache-Control": "private, no-store" },
  );
  return true;
}
