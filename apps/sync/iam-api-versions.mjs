/**
 * Room version routes (ADR-333): list, save, open, snapshot bytes, delete, create a room
 * from a version, toggle the room flag, and export a snapshot.
 *
 * A version is not a room. Every route first resolves the room's access exactly like the
 * board routes do, then applies the capability the ADR names. A public link is never a
 * source for versions: even a signed-in visitor who only got in through the link gets
 * "not found", because revoking access must close historical links too.
 */
import {
  accessForBoard,
  boardIdFor,
  fail,
  json,
  linkUnlockToken,
  readBody,
} from "./iam-http.mjs";
import { featureLimit, planLimitResponse, planFeatureResponse, roomLimit } from "./billing-guard.mjs";
import { emitMetric } from "./metrics-events.mjs";
import { createExportJob } from "./sync-export.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_NAME_MAX = 80;
export const ROOM_TITLE_MAX = 120;

function isUuid(value) {
  return typeof value === "string" && UUID.test(value);
}

/** One line, 1…`max` characters; the caller turns a problem into `422 BAD_INPUT`. */
export function nameProblem(value, max) {
  const name = String(value ?? "").trim();
  if (!name) return "a name is required";
  if (Array.from(name).length > max) return `the name must be at most ${max} characters`;
  return null;
}

/** Best effort: the mutation already happened, and an outbox failure must not undo it. */
async function recordEvent(ctx, { boardId, orgId, actorId, type, subject, payload }) {
  try {
    await ctx.store.recordEvents?.({
      boardId,
      orgId,
      actorId,
      actorType: "user",
      events: [{ type, subject, payload }],
    });
  } catch (error) {
    ctx.log?.error?.(`[versions] event ${type} failed:`, error.message);
  }
}

export async function handleVersionsRoutes(ctx) {
  const { request, response, store, method, parts, audit, requireUser } = ctx;

  if (parts[0] !== "boards" || !parts[1]) return false;
  if (parts[2] !== "versions" && parts[2] !== "versions-settings") return false;

  const boardId = parts[1];
  const me = requireUser();
  if (!me) return true;

  const board = await store.getIamBoard(boardId);
  if (!board) {
    fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found");
    return true;
  }
  // An unclaimed room is closed (ADR-174); it has no versions to describe either.
  if (!board.owner_id) {
    fail(response, 403, "UNCLAIMED", "this room has no owner");
    return true;
  }

  const resolved = await accessForBoard({
    store,
    boardId,
    userId: me.id,
    unlockToken: linkUnlockToken(request),
  });
  const access = resolved?.access ?? {
    allowed: false,
    role: null,
    capabilities: [],
    sources: [],
    reason: "NOT_FOUND",
  };
  if (!access.allowed) {
    if (access.reason === "ORG_SUSPENDED") {
      fail(response, 403, "ORG_SUSPENDED", "this organisation is suspended");
      return true;
    }
    fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found");
    return true;
  }
  // The link visitor gets no list, no snapshot and no export, signed in or not.
  if (Array.isArray(access.sources) && access.sources.length === 1 && access.sources[0] === "link") {
    fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found");
    return true;
  }

  const capabilities = new Set(access.capabilities ?? []);
  const versionsEnabled = Boolean(board.versions_enabled);
  const versionId = parts[3] ?? null;

  if (parts[2] === "versions-settings") {
    if (parts.length !== 3 || method !== "PATCH") return false;
    if (!capabilities.has("board.manage")) {
      fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can change room settings");
      return true;
    }
    const body = await readBody(request);
    if (!body || typeof body.enabled !== "boolean") {
      fail(response, 422, "BAD_INPUT", "enabled must be true or false");
      return true;
    }
    const enabled = await store.setVersionsEnabled(boardId, body.enabled);
    if (enabled === null) {
      fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found");
      return true;
    }
    await audit({
      actorId: me.id,
      orgId: board.org_id,
      boardId,
      action: "room.versionsToggled",
      after: { enabled },
    });
    await recordEvent(ctx, {
      boardId,
      orgId: board.org_id,
      actorId: me.id,
      type: "room.versionsToggled",
      subject: boardId,
      payload: { enabled },
    });
    emitMetric({
      name: "room.versionsToggled",
      orgId: board.org_id,
      actorId: me.id,
      boardId,
      props: { enabled },
    });
    json(response, 200, { enabled });
    return true;
  }

  // Everything below owns a version id. A malformed one is simply absent, not a 500.
  if (parts.length > 3 && !isUuid(versionId)) {
    fail(response, 404, "NOT_FOUND", "this version is not available");
    return true;
  }

  if (parts.length === 3 && method === "GET") {
    const versions = await store.listBoardVersions(boardId);
    json(response, 200, {
      versions,
      enabled: versionsEnabled,
      // The flag only controls saving; reading and copying existing versions stay open.
      canSave: versionsEnabled && capabilities.has("board.edit"),
      canCreateRoom: capabilities.has("board.manage"),
    });
    return true;
  }

  if (parts.length === 3 && method === "POST") {
    if (!capabilities.has("board.edit")) {
      fail(response, 403, "FORBIDDEN", "you cannot save a version of this room");
      return true;
    }
    if (!versionsEnabled) {
      fail(
        response,
        409,
        "VERSIONS_DISABLED",
        "versioning is off; turn it on in the room settings",
      );
      return true;
    }
    const body = await readBody(request);
    const problem = nameProblem(body?.name, VERSION_NAME_MAX);
    if (problem) {
      fail(response, 422, "BAD_INPUT", problem);
      return true;
    }
    const version = await store.saveBoardVersion({
      boardId,
      orgId: board.org_id,
      actorId: me.id,
      name: String(body.name).trim(),
    });
    if (!version) {
      fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found");
      return true;
    }
    await audit({
      actorId: me.id,
      orgId: board.org_id,
      boardId,
      action: "version.saved",
      subject: version.id,
      after: { frameCount: version.frameCount },
    });
    await recordEvent(ctx, {
      boardId,
      orgId: board.org_id,
      actorId: me.id,
      type: "version.saved",
      subject: version.id,
      payload: { frameCount: version.frameCount },
    });
    emitMetric({
      name: "version.saved",
      orgId: board.org_id,
      actorId: me.id,
      boardId,
      props: { frameCount: version.frameCount },
    });
    json(response, 201, { version });
    return true;
  }

  if (parts.length === 4 && method === "GET") {
    const version = await store.getBoardVersion(boardId, versionId);
    if (!version) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    json(response, 200, { version });
    return true;
  }

  if (parts.length === 5 && parts[4] === "state" && method === "GET") {
    const state = await store.getBoardVersionState(boardId, versionId);
    if (!state) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    const bytes = Buffer.from(state);
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
      "Content-Length": bytes.length,
    });
    response.end(bytes);
    return true;
  }

  if (parts.length === 4 && method === "DELETE") {
    const version = await store.getBoardVersion(boardId, versionId);
    if (!version) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    // Only the author, and only while that person still has access to the room
    // (ADR-333: room owners cannot delete someone else's version in this delivery).
    const authorId = await store.getBoardVersionAuthor(boardId, versionId);
    if (authorId !== me.id) {
      fail(response, 403, "FORBIDDEN", "only the author can delete this version");
      return true;
    }
    const deleted = await store.deleteBoardVersion(boardId, versionId);
    if (!deleted) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    await audit({
      actorId: me.id,
      orgId: board.org_id,
      boardId,
      action: "version.deleted",
      subject: versionId,
    });
    await recordEvent(ctx, {
      boardId,
      orgId: board.org_id,
      actorId: me.id,
      type: "version.deleted",
      subject: versionId,
      payload: {},
    });
    emitMetric({
      name: "version.deleted",
      orgId: board.org_id,
      actorId: me.id,
      boardId,
      props: {},
    });
    json(response, 200, { ok: true });
    return true;
  }

  if (parts.length === 5 && parts[4] === "duplicate" && method === "POST") {
    if (!capabilities.has("board.manage")) {
      fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can create a room");
      return true;
    }
    const version = await store.getBoardVersion(boardId, versionId);
    if (!version) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    const body = await readBody(request);
    const rawKey = request.headers["idempotency-key"];
    const idempotencyKey = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!idempotencyKey || idempotencyKey.length > 200) {
      fail(response, 422, "BAD_INPUT", "Idempotency-Key is required");
      return true;
    }
    // The key is checked before the plan limit: a retry returns the room the first call
    // created even if that room was the one that filled the plan's ceiling.
    const existing = await store.findBoardVersionCopy({
      versionId,
      actorId: me.id,
      idempotencyKey,
    });
    if (existing) {
      json(response, 201, { board: existing.board });
      return true;
    }
    // The dialog offers `<room> — <version>`; a long room title is shortened, not refused.
    const fallback = Array.from(`${board.title || "Untitled"} — ${version.name}`)
      .slice(0, ROOM_TITLE_MAX)
      .join("");
    const title = String(body?.name ?? "").trim() || fallback;
    const problem = nameProblem(title, ROOM_TITLE_MAX);
    if (problem) {
      fail(response, 422, "BAD_INPUT", problem);
      return true;
    }
    // A copy is a new active room in the same organisation (§2.4).
    if (board.org_id) {
      const roomProblem = await roomLimit(store, board.org_id);
      if (roomProblem) {
        // The first attempt may have committed while this one waited for the plan
        // answer; then the retry still gets its room rather than a limit error.
        const raced = await store.findBoardVersionCopy({
          versionId,
          actorId: me.id,
          idempotencyKey,
        });
        if (raced) {
          json(response, 201, { board: raced.board });
          return true;
        }
        planLimitResponse(response, roomProblem);
        return true;
      }
    }
    const newId = boardIdFor(title);
    const copy = await store.duplicateBoardFromVersion({
      sourceBoardId: boardId,
      versionId,
      newId,
      title,
      ownerId: me.id,
      idempotencyKey,
      orgId: board.org_id,
    });
    if (!copy) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    // An idempotent retry returns the first room and writes no second action.
    if (!copy.reused) {
      await audit({
        actorId: me.id,
        orgId: board.org_id,
        boardId: copy.board.id,
        action: "version.roomCreated",
        subject: versionId,
        after: { sourceBoardId: boardId, frameCount: version.frameCount },
      });
      await recordEvent(ctx, {
        boardId: copy.board.id,
        orgId: board.org_id,
        actorId: me.id,
        type: "version.roomCreated",
        subject: versionId,
        payload: { sourceBoardId: boardId, frameCount: version.frameCount },
      });
      emitMetric({
        name: "version.roomCreated",
        orgId: board.org_id,
        actorId: me.id,
        boardId: copy.board.id,
        props: { sourceBoardId: boardId, versionId, frameCount: version.frameCount },
      });
    }
    json(response, 201, { board: copy.board });
    return true;
  }

  if (parts.length === 5 && parts[4] === "export" && method === "POST") {
    if (!capabilities.has("board.export")) {
      fail(response, 403, "FORBIDDEN", "you cannot export this room");
      return true;
    }
    const version = await store.getBoardVersion(boardId, versionId);
    if (!version) {
      fail(response, 404, "NOT_FOUND", "this version is not available");
      return true;
    }
    const body = (await readBody(request)) ?? {};
    const scope = String(body.scope ?? "board");
    const format = String(body.format ?? "");
    if (!["selection", "frame", "board"].includes(scope)) {
      fail(response, 422, "BAD_SCOPE", "unknown export scope");
      return true;
    }
    if (!["png", "pdf"].includes(format)) {
      fail(response, 422, "BAD_FORMAT", "unknown export format");
      return true;
    }
    // PDF is a paid export (§2.2), the same rule the room export follows.
    if (format === "pdf" && board.org_id) {
      const problem = await featureLimit(store, board.org_id, "export.pdf");
      if (problem) {
        planFeatureResponse(response, problem);
        return true;
      }
    }
    const objectCount = Number(body.objectCount ?? 0);
    const jobId = createExportJob({
      boardId,
      orgId: board.org_id,
      userId: me.id,
      scope,
      format,
      objectCount,
      versionId,
    });
    await audit({
      actorId: me.id,
      orgId: board.org_id,
      boardId,
      action: "export.requested",
      subject: format,
      after: { scope, format, versionId, objectCount },
    });
    emitMetric({
      name: "export.requested",
      orgId: board.org_id,
      actorId: me.id,
      boardId,
      props: { scope, format, versionId, objectCount },
    });
    // The existing export API answers `{ jobId }`; the version route keeps the same job
    // registry and offers the nested shape the viewer expects.
    json(response, 201, { job: { id: jobId } });
    return true;
  }

  return false;
}
