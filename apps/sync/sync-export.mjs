/**
 * Export HTTP surface (ADR-071, ADR-085).
 *
 * A visible artefact is one grant, a whole-board backup is another; both leave an audit
 * trail. The actual PNG/PDF rendering is client-side, so the job only owns the
 * request/completion records, kept in memory and pruned on the next request.
 */
import { randomUUID } from "node:crypto";
import { featureLimit, planFeatureResponse } from "./billing-guard.mjs";
import { readJsonBody, readJsonBodyResult } from "./http-body.mjs";
import { buildBoardBackup, verifyBoardBackup } from "./backup.mjs";
import { BACKUP_ASSET_LIMIT, BackupTooLarge, collectBackupAssets } from "./backup-assets.mjs";
import { applyBoardBackup, assetOutcome } from "./backup-restore.mjs";
import { Y } from "./y.mjs";
import { listTours } from "./pg/tours.mjs";
import { remapTourBackup, validTourSection } from "./backup-tours.mjs";
import { importTourBackup, requireTourRestoreSupport } from "./backup-tour-import.mjs";
import { CommandError } from "./command-error.mjs";

/**
 * The scopes an export job accepts (ADR-071, ADR-337).
 *
 * A deck handout is a PDF by definition: one page per slide with the deck format's
 * page size, so `deck` never pairs with a PNG. The table and quiz rendering happen in
 * the client; the job is still the one audit and entitlement door.
 */
export const EXPORT_SCOPES = Object.freeze(["selection", "frame", "board", "deck"]);

/** The `422` code for a bad request, or null when the pair is acceptable. */
export function exportRequestProblem(scope, format) {
  if (!EXPORT_SCOPES.includes(scope)) return "BAD_SCOPE";
  if (!["png", "pdf"].includes(format)) return "BAD_FORMAT";
  if (scope === "deck" && format !== "pdf") return "BAD_FORMAT";
  return null;
}

/**
 * The request body of a backup with images (§5.3).
 *
 * The 200 MiB ceiling is measured on the bytes themselves, and base64 adds a third:
 * 200 MiB becomes ~267 MiB inside the JSON. The slack covers the rest of the bundle
 * (widgets, comments, the manifest) without becoming a second, larger limit.
 */
export const BACKUP_IMPORT_BODY_LIMIT =
  Math.ceil((BACKUP_ASSET_LIMIT * 4) / 3) + 16 * 1024 * 1024;

/**
 * The download name of a room backup (ADR-254 §4.1).
 *
 * The extension is the public name; the format id inside the file stays `remo.board`,
 * and import never looks at the filename, so a `.remo-backup.json` from 0.8.0 opens.
 */
export function backupDisposition(title) {
  const slug =
    String(title || "board")
      .toLowerCase()
      .replace(/[^a-z0-9а-яё]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "board";
  const filename = `${slug}.remuka-backup.json`;
  if (/^[a-z0-9-]+$/.test(slug)) return `attachment; filename="${filename}"`;
  return `attachment; filename="board.remuka-backup.json"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Export jobs are in-memory: they die with the process, like a download prompt.
 *
 * Kept at module scope because the version export route (`iam-api-versions.mjs`) creates
 * a job through the same registry the completion route drains: one mechanism, two
 * sources of work, not a second job table.
 */
const exportJobs = new Map();

function pruneExportJobs() {
  const cutoff = Date.now() - 60 * 60_000;
  for (const [id, job] of exportJobs) {
    if (job.createdAt < cutoff) exportJobs.delete(id);
  }
}

/**
 * Record one export job and return its id. `versionId` is present only for an export of
 * a snapshot; the completion route then carries it into the audit row.
 */
export function createExportJob({
  boardId,
  orgId,
  userId,
  scope,
  format,
  objectCount = 0,
  versionId = null,
}) {
  pruneExportJobs();
  const jobId = randomUUID();
  exportJobs.set(jobId, {
    boardId,
    orgId,
    userId,
    scope,
    format,
    objectCount,
    versionId,
    createdAt: Date.now(),
  });
  return jobId;
}

export function createExportRoutes({
  store,
  docs,
  files,
  getDocument = (boardId) => docs.get(boardId),
  ingestImage = null,
  sessionFromRequest,
  accessForBoard,
  linkUnlockToken,
  emitMetric,
}) {
  /**
   * Board access for a request. `caller` is set when the command route already resolved
   * who is asking (a session or an integration token, ADR-096); export routes call this
   * without one, which keeps them session-only.
   */
  async function boardAccessForRequest(request, boardId, caller = null) {
    const session = caller ? null : await sessionFromRequest(request, store);
    const resolved = await accessForBoard({
      store,
      boardId,
      userId: caller?.user?.id ?? session?.user?.id ?? null,
      unlockToken: linkUnlockToken(request),
    });
    if (!resolved?.access?.allowed) {
      // An organisation suspended for abuse still leaves its administrators their data
      // (ADR-259 §4): export and backup are the only capabilities the bypass grants, and
      // import still needs `board.edit`, which remains denied.
      const exportOnly = resolved?.orgSuspended && resolved?.isOrgAdmin;
      if (!exportOnly) return null;
      return {
        session,
        caller,
        resolved: {
          ...resolved,
          access: {
            allowed: true,
            role: "viewer",
            capabilities: ["board.read", "board.export", "board.backup"],
            sources: ["owner"],
            reason: "ORG_SUSPENDED_EXPORT",
            aclVersion: resolved.facts?.board?.aclVersion ?? 1,
          },
        },
        board: resolved.facts.board,
        iam: await store.getIamBoard?.(boardId),
      };
    }
    return {
      session,
      caller,
      resolved,
      board: resolved.facts.board,
      iam: await store.getIamBoard?.(boardId),
    };
  }

  async function handleExportRoutes({ request, response, url }) {
    const jobMatch = url.pathname.match(/^\/boards\/([^/]+)\/export-jobs$/);
    const completeMatch = url.pathname.match(
      /^\/boards\/([^/]+)\/export-jobs\/([^/]+)\/complete$/,
    );
    const backupMatch = url.pathname.match(/^\/boards\/([^/]+)\/backup$/);
    const importMatch = url.pathname.match(/^\/boards\/([^/]+)\/backup\/import$/);
    if (!jobMatch && !completeMatch && !backupMatch && !importMatch) return false;
    // Disk mode is a development fallback without IAM; there is no role to check an
    // export grant against, so the route does not exist there.
    if (typeof store.accessFacts !== "function") return false;

    const boardId = decodeURIComponent(
      (jobMatch ?? completeMatch ?? backupMatch ?? importMatch)[1],
    );
    const access = await boardAccessForRequest(request, boardId);
    if (!access) {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "RESOURCE_NOT_AVAILABLE" }));
      return true;
    }
    const actorId = access.session?.user?.id ?? null;
    const orgId = access.iam?.org_id ?? access.board.orgId ?? null;
    const title = access.iam?.title ?? "";

    if (backupMatch && request.method === "GET") {
      if (!access.resolved.access.capabilities.includes("board.backup")) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "FORBIDDEN" }));
        return true;
      }
      const live = docs.get(boardId) ?? store.rooms?.get(boardId)?.ydoc;
      const state = live ? Y.encodeStateAsUpdate(live) : await store.readBoardState?.(boardId);
      const comments = await store.commentsForBackup?.(boardId);
      // `?assets=none` is the explicit backup without images (§5.3, §9.9): the same
      // bundle, the same checksum, metadata only. It is never the silent result of the
      // 200 MiB ceiling — that one is a `413` with an offer.
      const withImages = url.searchParams.get("assets") !== "none";
      // Two passes over one state: the first names the files the document uses, the
      // second carries their bytes. Reading ids from the finished bundle means the
      // archive can never name a file the widgets do not.
      const omitTours = url.searchParams.get("tours") === "none";
      const tours = !omitTours && store.pool && orgId ? await listTours(store, orgId, boardId) : [];
      const draft = buildBoardBackup({ state, boardId, title, comments, tours });
      if (!validTourSection(draft)) {
        response.writeHead(422, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "TOUR_TARGET_MISSING" }));
        return true;
      }
      let assets = [];
      try {
        assets = await collectBackupAssets({
          store,
          files,
          orgId,
          widgets: draft.widgets,
          withData: withImages,
        });
      } catch (error) {
        if (!(error instanceof BackupTooLarge)) throw error;
        response.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
        response.end(
          JSON.stringify({
            error: error.code,
            message: "this room is too large for a backup with images",
            limit: error.limit,
          }),
        );
        return true;
      }
      const bundle = assets.length
        ? buildBoardBackup({ state, boardId, title, comments, assets, tours })
        : draft;
      const body = JSON.stringify(bundle);
      await store.recordAudit?.({
        actorId,
        orgId,
        boardId,
        action: "export.requested",
        subject: "backup",
        after: { format: "backup", counts: bundle.manifest.counts },
      });
      await store.recordAudit?.({
        actorId,
        orgId,
        boardId,
        action: "export.completed",
        subject: "backup",
        after: { format: "backup", bytes: Buffer.byteLength(body) },
      });
      emitMetric({
        name: "export.requested",
        orgId,
        actorId,
        boardId,
        props: { scope: "board", format: "backup", objectCount: bundle.manifest.counts.widgets },
      });
      emitMetric({
        name: "export.completed",
        orgId,
        actorId,
        boardId,
        props: { scope: "board", format: "backup", bytes: Buffer.byteLength(body) },
      });
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": backupDisposition(title),
        ...(omitTours ? { "X-Remo-Backup-Tours": "none" } : {}),
      });
      response.end(body);
      return true;
    }

    if (importMatch && request.method === "POST") {
      if (!access.resolved.access.capabilities.includes("board.edit")) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "FORBIDDEN" }));
        return true;
      }
      const userId = actorId;
      if (!userId) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "ACCOUNT_REQUIRED" }));
        return true;
      }
      if (!ingestImage) {
        response.writeHead(501, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "FILES_UNAVAILABLE" }));
        return true;
      }

      const body = await readJsonBodyResult(request, BACKUP_IMPORT_BODY_LIMIT);
      if (!body.ok) {
        const status = body.error === "TOO_LARGE" ? 413 : 422;
        response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        response.end(
          JSON.stringify({
            error: body.error,
            message:
              body.error === "TOO_LARGE"
                ? "this backup exceeds the import limit; use a backup without images"
                : "the request is not a JSON backup",
          }),
        );
        return true;
      }
      let bundle = body.value;
      // The checksum is verified on the server too: the browser's check protects the
      // person who chose the file, this one protects the room from any other caller.
      if (!verifyBoardBackup(bundle)) {
        response.writeHead(422, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "BAD_BACKUP" }));
        return true;
      }

      const supportsTiming = request.headers?.["x-remo-tour-schema"] === "2";
      if (bundle.version === 4) {
        try {
          await requireTourRestoreSupport(store.pool, orgId, boardId, bundle, supportsTiming);
        } catch (error) {
          response.writeHead(error instanceof CommandError ? error.status : 503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: error instanceof CommandError ? error.code : "NOT_PERSISTED" }));
          return true;
        }
        try {
          bundle = remapTourBackup(bundle);
        } catch {
          response.writeHead(422, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "BAD_BACKUP" }));
          return true;
        }
      }

      // Assets with bytes become rows in the target organisation through the upload
      // pipeline (§4.2); the imports keep their new ids. An asset without `data` keeps
      // the old id and shows the unavailable placeholder (§9.6).
      const fileIds = new Map();
      for (const asset of Array.isArray(bundle.assets) ? bundle.assets : []) {
        if (typeof asset?.data !== "string" || !asset.data) continue;
        if (typeof asset.fileId !== "string" || !asset.fileId) continue;
        let ingested;
        try {
          ingested = await ingestImage({
            orgId,
            boardId,
            userId,
            buffer: Buffer.from(asset.data, "base64"),
            // The backup does not carry the user's file name; the type is what the
            // pipeline reads from the bytes anyway.
            filename: "image",
            // The room is replaced, not added to: its old pictures are removed by the
            // same operation, so the per-room count starts from the backup itself.
            roomImages: false,
          });
        } catch (error) {
          if (error?.code === "PLAN_LIMIT" && error.problem) {
            planLimitResponse(response, error.problem);
            return true;
          }
          const status =
            error?.code === "too_large" || error?.code === "too_many_pixels"
              ? 413
              : error?.code === "bad_type"
                ? 415
                : error?.code === "busy"
                  ? 503
                  : 500;
          response.writeHead(status, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              error:
                status === 413
                  ? "TOO_LARGE"
                  : status === 415
                    ? "BAD_TYPE"
                    : status === 503
                      ? "SERVER_BUSY"
                      : "IMPORT_FAILED",
              message: "one image in this backup could not be stored",
            }),
          );
          return true;
        }
        fileIds.set(asset.fileId, ingested.row.id);
        await store.recordAudit?.({
          actorId,
          orgId,
          boardId,
          action: "file.imported",
          subject: ingested.row.id,
          after: { sourceFileId: asset.fileId, bytes: ingested.bytes },
        });
      }

      // One document replacement, the same result the browser import produced before
      // pictures moved to the server (ADR-071, ADR-249 §5.3).
      const doc = await getDocument(boardId);
      if (!doc) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "RESOURCE_NOT_AVAILABLE" }));
        return true;
      }
      const outcome = assetOutcome(bundle);
      const finish = async (applied, canManage, transaction = null) => {
        // A discussion is separately governed (`board.manage`, ADR-161): an editor may
        // replace the document, but an import must not become a way to erase comments.
        if (canManage && Array.isArray(bundle.comments)) {
          await store.replaceCommentsFromBackup?.(boardId, bundle.comments, transaction);
          await store.recordAudit?.({
            actorId,
            orgId,
            boardId,
            action: "comment.restored",
            after: { threads: bundle.comments.length },
          });
        }

        await store.recordAudit?.({
          actorId,
          orgId,
          boardId,
          action: "board.imported",
          subject: "backup",
          after: {
            version: bundle.manifest.version,
            widgets: applied.widgets,
            assets: outcome.restored,
            placeholders: outcome.placeholders,
            comments: canManage && Array.isArray(bundle.comments),
          },
        });
      };
      let applied;
      if (bundle.version === 4) {
        try {
          applied = await importTourBackup({
            store, boardId, orgId, actorId, doc, bundle, fileIds, finish, supportsTiming,
            getAccess: () => boardAccessForRequest(request, boardId),
          });
        } catch (error) {
          response.writeHead(error instanceof CommandError ? error.status : 503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: error instanceof CommandError ? error.code : "NOT_PERSISTED" }));
          return true;
        }
      } else {
        applied = applyBoardBackup(doc, bundle, { fileIds });
        const persisted = await store.flushRoom?.(boardId);
        if (store.flushRoom && !persisted) {
          response.writeHead(503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "NOT_PERSISTED" }));
          return true;
        }

        await finish(applied, access.resolved.access.capabilities.includes("board.manage"));
      }
      emitMetric({
        name: "board.imported",
        orgId,
        actorId,
        boardId,
        props: { assets: outcome.restored, placeholders: outcome.placeholders },
      });
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(
        JSON.stringify({
          imported: {
            widgets: applied.widgets,
            assets: outcome.restored,
            placeholders: outcome.placeholders,
          },
        }),
      );
      return true;
    }

    if (jobMatch && request.method === "POST") {
      const body = (await readJsonBody(request)) ?? {};
      const scope = String(body.scope ?? "");
      const format = String(body.format ?? "");
      const problem = exportRequestProblem(scope, format);
      if (problem) {
        response.writeHead(422, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: problem }));
        return true;
      }
      if (!access.resolved.access.capabilities.includes("board.export")) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "FORBIDDEN" }));
        return true;
      }
      // PDF is a paid export (§2.2). PNG stays available on every plan; the watermark is
      // the client's other, softer reminder.
      if (format === "pdf") {
        const problem = await featureLimit(store, orgId, "export.pdf");
        if (problem) {
          planFeatureResponse(response, problem);
          return true;
        }
      }
      const objectCount = Number(body.objectCount ?? 0);
      const jobId = createExportJob({
        boardId,
        orgId,
        userId: actorId,
        scope,
        format,
        objectCount,
      });
      await store.recordAudit?.({
        actorId,
        orgId,
        boardId,
        action: "export.requested",
        subject: format,
        after: { scope, format, objectCount },
      });
      emitMetric({
        name: "export.requested",
        orgId,
        actorId,
        boardId,
        props: { scope, format, objectCount },
      });
      response.writeHead(201, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ jobId }));
      return true;
    }

    if (completeMatch && request.method === "POST") {
      const jobId = decodeURIComponent(completeMatch[2]);
      const job = exportJobs.get(jobId);
      if (!job || job.boardId !== boardId || job.userId !== actorId) {
        response.writeHead(409, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "JOB_NOT_FOUND" }));
        return true;
      }
      const body = (await readJsonBody(request)) ?? {};
      const bytes = Number(body.bytes ?? 0);
      exportJobs.delete(jobId);
      await store.recordAudit?.({
        actorId,
        orgId,
        boardId,
        action: "export.completed",
        subject: job.format,
        after: {
          scope: job.scope,
          format: job.format,
          bytes,
          ...(job.versionId ? { versionId: job.versionId } : {}),
        },
      });
      emitMetric({
        name: "export.completed",
        orgId,
        actorId,
        boardId,
        props: {
          scope: job.scope,
          format: job.format,
          bytes,
          ...(job.versionId ? { versionId: job.versionId } : {}),
        },
      });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return true;
    }

    return false;
  }

  return { handleExportRoutes, boardAccessForRequest };
}
