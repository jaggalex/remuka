/**
 * The `files` rows behind image objects (ADR-249, `spec/images.md` §3.1, §5).
 *
 * Every method runs under the request's tenant (`app.org_id`, ADR-178), so the policy on
 * `files` is the second wall behind the route's own access check. The two deliberate
 * exceptions happen before a tenant exists: the read route must learn a file's
 * organisation, and a copy into another organisation must see the source row. Neither
 * may be a plain read — `FORCE ROW LEVEL SECURITY` answers `null` for an unset tenant —
 * so both ask `remo_file_org` (schema 25) for the organisation and then read the row
 * under it.
 */
import { randomUUID } from "node:crypto";
import { withoutTenant } from "../tenant.mjs";

/** Install-wide gauge, for the metrics collector's owner connection only. */
const INSTALLATION_STORAGE_TOTAL = `select
  (select coalesce(sum(stored_bytes), 0) from files where status = 'ready') +
  (select coalesce(sum(octet_length(cover_data)), 0) from boards where cover_data is not null)
  as bytes`;
const COLUMNS = `id, org_id, board_id, uploaded_by, sha256, mime, bytes, stored_bytes,
                 width, height, dominant_color, variants, original_name, status,
                 created_at, unreferenced_since, deleted_at`;

/** Does the open room show this file right now? */
function shownInDocument(ydoc, fileId) {
  for (const widget of ydoc?.getMap("widgets").values() ?? []) {
    if (widget?.type === "image" && widget.fileId === fileId) return true;
  }
  return false;
}

export const fileMethods = {
  /**
   * Insert one uploaded file, or return the ready row that already holds the same bytes.
   *
   * The conflict target repeats the partial index predicate because Postgres cannot
   * infer a partial unique index without it. A duplicate upload writes no row and the
   * caller removes the storage keys it wrote for the rejected id.
   */
  async createFile({
    id,
    orgId,
    boardId,
    uploadedBy,
    sha256,
    mime,
    bytes,
    storedBytes,
    width,
    height,
    dominantColor = null,
    variants,
    originalName = null,
  }) {
    const { rows } = await this.pool.query(
      `insert into files
         (id, org_id, board_id, uploaded_by, sha256, mime, bytes, stored_bytes,
          width, height, dominant_color, variants, original_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
       on conflict (org_id, sha256) where status = 'ready' do nothing
       returning ${COLUMNS}`,
      [
        id,
        orgId,
        boardId ?? null,
        uploadedBy ?? null,
        sha256,
        mime,
        bytes,
        storedBytes,
        width,
        height,
        dominantColor,
        JSON.stringify(variants ?? {}),
        originalName,
      ],
    );
    if (rows[0]) return rows[0];
    // The duplicate case: the existing row is the answer, inside this organisation only.
    // It may wait for the collector since its last room dropped it; the new object is not in
    // the projection yet, so the month of grace starts over here (ADR-371).
    const existing = await this.pool.query(
      `update files set unreferenced_since = null
        where org_id = $1 and sha256 = $2 and status = 'ready'
        returning ${COLUMNS}`,
      [orgId, sha256],
    );
    return existing.rows[0] ?? null;
  },

  async fileById(id) {
    const { rows } = await this.pool.query(
      `select ${COLUMNS} from files where id = $1`,
      [id],
    );
    return rows[0] ?? null;
  },

  /**
   * Cross-tenant boundary: `/files/:id/...` is answered without `app.org_id`, so the
   * organisation has to come from the row itself. `FORCE ROW LEVEL SECURITY` hides that
   * row from the app role, so the answer comes from the `security definer` lookup that
   * owns the read (schema 25) — the same mechanism `boardOrg` uses for a room. The row
   * is then read again under this organisation, so a stale answer proves nothing.
   */
  async fileOrgId(id) {
    const { rows } = await this.pool.query("select remo_file_org($1) as org_id", [id]);
    return rows[0]?.org_id ?? null;
  },

  /**
   * May this room show the file? Either an `image` object in its projection points at
   * it, the file was uploaded here and the object is about to be created (§4.3), or a
   * version of this room holds it (ADR-333: a snapshot keeps its pictures alive).
   * All halves are tenant rows, so a file from another organisation can never match.
   *
   * The projection follows the document by a second or more, and a browser that got `404`
   * waits half a minute before it asks again. An open room therefore also answers from its
   * document: a file reused from another room has no `board_id` here to cover the gap
   * (ADR-371).
   */
  async fileUsedInBoard(fileId, boardId) {
    const { rows } = await this.pool.query(
      `select exists (
                select 1 from widgets
                 where board_id = $2 and type = 'image' and props->>'fileId' = $1
              ) or exists (
                select 1 from files where id = $1::uuid and board_id = $2
              ) or exists (
                select 1 from board_versions
                 where board_id = $2 and file_ids @> array[$1::uuid]
              ) as used`,
      [fileId, boardId],
    );
    return Boolean(rows[0]?.used) || shownInDocument(this.rooms?.get(boardId)?.ydoc, fileId);
  },

  /** Charge this organisation's ready originals, variants and room covers (§7). */
  async storedBytesForOrg(orgId) {
    const { rows } = await this.pool.query(
      `select
        (select coalesce(sum(stored_bytes), 0) from files where org_id = $1 and status = 'ready') +
        (select coalesce(sum(octet_length(cover_data)), 0) from boards where org_id = $1)
        as bytes`,
      [orgId],
    );
    return Number(rows[0]?.bytes ?? 0);
  },

  /**
   * The rooms that hold the most image bytes (`spec/images.md` §9.8).
   *
   * The join is `files.board_id` — the room the file was uploaded to — because that is
   * the room the storage page can open. Files shared by a paste inside one organisation
   * keep one id and one row (§5.2), so counting them once is also the only honest sum.
   * Filter files and rooms independently so names and bytes stay tenant-scoped even
   * on an installation where row-level security is not enabled.
   */
  async storageByRoom(orgId, limit = 5) {
    const capped = Math.max(1, Math.min(50, Number(limit) || 5));
    const { rows } = await this.pool.query(
      `select b.id as "boardId", b.title, a.slug,
              (coalesce(f.bytes, 0) + coalesce(octet_length(b.cover_data), 0))::bigint as bytes
         from boards b
         left join board_addresses a on a.board_id = b.id and a.retired_at is null
         left join (select board_id, sum(stored_bytes) as bytes from files
                     where org_id = $1 and status = 'ready' group by board_id) f
           on f.board_id = b.id
        where b.org_id = $1 and (f.board_id is not null or b.cover_data is not null)
        order by bytes desc, b.id
        limit $2`,
      [orgId, capped],
    );
    return rows.map((row) => ({
      boardId: row.boardId,
      title: row.title ?? "",
      slug: row.slug ?? null,
      bytes: Number(row.bytes),
    }));
  },

  /**
   * Every `ready` file with the one fact the collector needs: does any `image` widget
   * point at it, or does a room version hold it (ADR-333)?
   *
   * The collector runs on a timer, not in a request, so there is no tenant to read under.
   * One owner connection answers the whole installation in a single repeatable-read
   * snapshot; each row is then changed under its own organisation (`withTenant`), so the
   * policy still decides the write. Rooms in the trash keep their widgets, so they count
   * as references without a second condition.
   */
  async filesForCollection() {
    return this.withOwnerClient(async (client) => {
      await client.query("begin isolation level repeatable read read only");
      try {
        const { rows } = await client.query(
          `select f.id, f.org_id, f.unreferenced_since,
                  exists (
                    select 1 from widgets w
                     where w.type = 'image' and w.props->>'fileId' = f.id::text
                  ) or exists (
                    select 1 from board_versions v
                     where v.org_id = f.org_id and v.file_ids @> array[f.id]
                  ) as referenced
             from files f
            where f.status = 'ready'
            order by f.created_at, f.id`,
        );
        await client.query("commit");
        return rows;
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      }
    });
  },

  /**
   * Bytes held by ready files across the whole installation, for the `/metrics` gauge.
   * Like `filesForCollection`, this is a background read with no tenant, so it uses the
   * owner connection; the quota itself stays per organisation (`storedBytesForOrg`).
   */
  async totalStoredBytes() {
    return this.withOwnerClient(async (client) => {
      const { rows } = await client.query(
        INSTALLATION_STORAGE_TOTAL,
      );
      return Number(rows[0]?.bytes ?? 0);
    });
  },

  /** Image objects currently in the room, for `REMO_FILES_PER_ROOM`. */
  async imageCountForBoard(boardId) {
    const { rows } = await this.pool.query(
      "select count(*)::int as count from widgets where board_id = $1 and type = 'image'",
      [boardId],
    );
    return Number(rows[0]?.count ?? 0);
  },

  /** The garbage collector's soft delete: keys go first, the row stays for audit (§5.4). */
  async deleteFile(id) {
    const { rows } = await this.pool.query(
      `update files
          set status = 'deleted', deleted_at = now()
        where id = $1 and status = 'ready'
        returning ${COLUMNS}`,
      [id],
    );
    return rows[0] ?? null;
  },

  async touchUnreferenced(id) {
    const { rows } = await this.pool.query(
      `update files
          set unreferenced_since = coalesce(unreferenced_since, now())
        where id = $1 and status = 'ready'
        returning id, unreferenced_since`,
      [id],
    );
    return rows[0] ?? null;
  },

  async clearUnreferenced(id) {
    const { rows } = await this.pool.query(
      `update files
          set unreferenced_since = null
        where id = $1 and unreferenced_since is not null
        returning id`,
      [id],
    );
    return rows[0] ?? null;
  },

  /**
   * Copy a file into another organisation (§5.2). The source organisation comes from the
   * same `security definer` lookup `fileOrgId` uses, and the source row is read under it;
   * the insert then runs under the target tenant.
   *
   * `id` is supplied by the route so the storage keys can be written before the row and
   * removed if the insert loses to a concurrent duplicate. Without it the database
   * generates one, which is still correct but leaves the caller unable to clean up.
   */
  async copyFileForBoard({ fileId, targetOrgId, boardId, uploadedBy, id = null }) {
    const sourceOrgId = await this.fileOrgId(fileId);
    if (!sourceOrgId) return null;
    // The caller is inside the target tenant; leave it for the source read, because
    // `withTenant` refuses to switch an existing one.
    const source = await withoutTenant(() =>
      this.withTenant(sourceOrgId, async () => {
        const { rows } = await this.pool.query(
          `select ${COLUMNS} from files where id = $1 and status = 'ready'`,
          [fileId],
        );
        return rows[0] ?? null;
      }),
    );
    if (!source) return null;
    // Inside one organisation the object reuses the same fileId, so there is nothing to
    // copy (§5.2).
    if (source.org_id === targetOrgId) return source;

    const targetId = id ?? randomUUID();
    const inserted = await this.pool.query(
      `insert into files
         (id, org_id, board_id, uploaded_by, sha256, mime, bytes, stored_bytes,
          width, height, dominant_color, variants, original_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
       on conflict (org_id, sha256) where status = 'ready' do nothing
       returning ${COLUMNS}`,
      [
        targetId,
        targetOrgId,
        boardId ?? null,
        uploadedBy ?? null,
        source.sha256,
        source.mime,
        source.bytes,
        source.stored_bytes,
        source.width,
        source.height,
        source.dominant_color,
        JSON.stringify(source.variants ?? {}),
        source.original_name,
      ],
    );
    if (inserted.rows[0]) return inserted.rows[0];
    const existing = await this.pool.query(
      `select ${COLUMNS} from files
        where org_id = $1 and sha256 = $2 and status = 'ready'`,
      [targetOrgId, source.sha256],
    );
    return existing.rows[0] ?? null;
  },
};
