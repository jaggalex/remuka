/**
 * Room versions: immutable snapshots of a live room (ADR-333).
 *
 * A version is a row, not a room: it has no grants, no link, no socket and no update
 * path. `state` is the authoritative Yjs document encoded at save time; `frame_count`
 * and `file_ids` are the two facts the list and the files collector need without
 * opening that state.
 *
 * A room created from a version is an ordinary room. It copies the snapshot into a new
 * board, copies the member/team/organisation grants, never copies the link, and keeps
 * the origin as plain text on the board. The idempotency row is claimed before the
 * copy is built and filled with the new board afterwards, so a retry with the same key
 * returns the first room instead of creating a second one.
 */
import { Y } from "../y.mjs";
import { insertCurrentAddress } from "./room-addresses.mjs";
import { usedImageFiles } from "../backup.mjs";
import { projectBoard } from "../project.mjs";

/** A client may write any `fileId` into the document; only real UUIDs fit the column. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function versionRow(row) {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    // A deleted author keeps no name; the list shows an empty string rather than
    // inventing one (ADR-333: the version outlives the account).
    authorName: row.author_name ?? "",
    frameCount: Number(row.frame_count ?? 0),
  };
}

export const versionMethods = {
  /**
   * Encode the room as it is now and store it.
   *
   * A bound room is flushed first so the snapshot includes every acknowledged edit; a
   * room with no socket is read from its snapshot and log, exactly like a backup.
   */
  async saveBoardVersion({ boardId, orgId, actorId, name }) {
    const live = this.rooms.get(boardId);
    if (live) await this.flushRoom(boardId);
    const state = live
      ? Y.encodeStateAsUpdate(live.ydoc)
      : await this.readBoardState(boardId);
    if (!state) return null;

    const doc = new Y.Doc();
    let frameCount = 0;
    let fileIds = [];
    try {
      if (state.length) Y.applyUpdate(doc, new Uint8Array(state));
      const widgets = doc.getMap("widgets").toJSON();
      frameCount = Object.values(widgets).filter((widget) => widget?.type === "frame").length;
      // The document is client-writable (ADR-171); garbage must not fail the insert.
      fileIds = [...usedImageFiles(widgets).keys()].filter((fileId) => UUID.test(fileId));
    } finally {
      doc.destroy();
    }

    const { rows } = await this.pool.query(
      `with inserted as (
         insert into board_versions
           (org_id, board_id, name, created_by, state, frame_count, file_ids)
         values ($1, $2, $3, $4, $5, $6, $7::uuid[])
         returning id, name, created_at, frame_count, created_by
       )
       select i.id, i.name, i.created_at, i.frame_count, u.name as author_name
         from inserted i
         left join users u on u.id = i.created_by`,
      [orgId, boardId, name, actorId, Buffer.from(state), frameCount, fileIds],
    );
    return versionRow(rows[0]);
  },

  /** Newest first; the list never needs the snapshot bytes. */
  async listBoardVersions(boardId) {
    const { rows } = await this.pool.query(
      `select v.id, v.name, v.created_at, v.frame_count, u.name as author_name
         from board_versions v
         left join users u on u.id = v.created_by
        where v.board_id = $1
        order by v.created_at desc, v.id desc`,
      [boardId],
    );
    return rows.map(versionRow);
  },

  async getBoardVersion(boardId, versionId) {
    const { rows } = await this.pool.query(
      `select v.id, v.name, v.created_at, v.frame_count, u.name as author_name
         from board_versions v
         left join users u on u.id = v.created_by
        where v.board_id = $1 and v.id = $2`,
      [boardId, versionId],
    );
    return rows[0] ? versionRow(rows[0]) : null;
  },

  /** The author id, or null when the version is gone or its author's account was removed. */
  async getBoardVersionAuthor(boardId, versionId) {
    const { rows } = await this.pool.query(
      "select created_by from board_versions where board_id = $1 and id = $2",
      [boardId, versionId],
    );
    return rows[0] ? (rows[0].created_by ?? null) : null;
  },

  /** The stored Yjs update, or null when this room has no such version. */
  async getBoardVersionState(boardId, versionId) {
    const { rows } = await this.pool.query(
      "select state from board_versions where board_id = $1 and id = $2",
      [boardId, versionId],
    );
    return rows[0]?.state ?? null;
  },

  /** Hard delete; the route has already checked that the caller is the author. */
  async deleteBoardVersion(boardId, versionId) {
    const { rowCount } = await this.pool.query(
      "delete from board_versions where board_id = $1 and id = $2",
      [boardId, versionId],
    );
    return rowCount > 0;
  },

  async setVersionsEnabled(boardId, enabled) {
    const { rows } = await this.pool.query(
      `update boards set versions_enabled = $2 where id = $1
       returning versions_enabled`,
      [boardId, Boolean(enabled)],
    );
    return rows[0] ? Boolean(rows[0].versions_enabled) : null;
  },

  /** The room a previous call with this key created, or null. */
  async findBoardVersionCopy({ versionId, actorId, idempotencyKey }) {
    const { rows } = await this.pool.query(
      `select c.board_id, b.title
         from board_version_copies c
         join boards b on b.id = c.board_id
        where c.version_id = $1 and c.actor_id = $2 and c.idempotency_key = $3`,
      [versionId, actorId, idempotencyKey],
    );
    return rows[0]
      ? { board: { id: rows[0].board_id, title: rows[0].title }, reused: true }
      : null;
  },

  /**
   * Copy one snapshot into a new room (ADR-333, reusing the ADR-083 copy path).
   *
   * Returns `{ board: { id, title }, reused }`; `reused` is true when the key already
   * named a room, so the route can answer the same result without a second copy.
   */
  async duplicateBoardFromVersion({
    sourceBoardId,
    versionId,
    newId,
    title,
    ownerId,
    idempotencyKey,
    orgId,
  }) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");

      const existing = await client.query(
        `select c.board_id, b.title,
                (select a.slug from board_addresses a
                  where a.board_id = b.id and a.retired_at is null) as slug
           from board_version_copies c
           join boards b on b.id = c.board_id
          where c.version_id = $1 and c.actor_id = $2 and c.idempotency_key = $3`,
        [versionId, ownerId, idempotencyKey],
      );
      if (existing.rows[0]) {
        await client.query("rollback");
        return {
          board: {
            id: existing.rows[0].board_id,
            title: existing.rows[0].title,
            slug: existing.rows[0].slug,
          },
          reused: true,
        };
      }

      // Claim the key before building the copy. A concurrent request with the same key
      // waits on the unique index and then falls through to the winner's board.
      const claimed = await client.query(
        `insert into board_version_copies (org_id, version_id, actor_id, idempotency_key)
         values ($1, $2, $3, $4)
         on conflict (version_id, actor_id, idempotency_key) do nothing
         returning id`,
        [orgId, versionId, ownerId, idempotencyKey],
      );
      if (!claimed.rows[0]) {
        const winner = await client.query(
          `select c.board_id, b.title,
                  (select a.slug from board_addresses a
                    where a.board_id = b.id and a.retired_at is null) as slug
             from board_version_copies c
             join boards b on b.id = c.board_id
            where c.version_id = $1 and c.actor_id = $2 and c.idempotency_key = $3`,
          [versionId, ownerId, idempotencyKey],
        );
        await client.query("rollback");
        if (!winner.rows[0]) return null;
        return {
          board: {
            id: winner.rows[0].board_id,
            title: winner.rows[0].title,
            slug: winner.rows[0].slug,
          },
          reused: true,
        };
      }

      const { rows: found } = await client.query(
        `select v.id, v.name, v.created_at, v.state, v.frame_count, b.icon,
                b.org_id, b.team_id
           from board_versions v
           join boards b on b.id = v.board_id
          where v.id = $1 and v.board_id = $2`,
        [versionId, sourceBoardId],
      );
      if (!found[0]) {
        await client.query("rollback");
        return null;
      }
      const version = found[0];

      const doc = new Y.Doc();
      let projection;
      let snapshot;
      try {
        if (version.state?.length) Y.applyUpdate(doc, new Uint8Array(version.state));
        // The new room has its own title; the version's title is the room's name, not a
        // second document property.
        doc.getMap("meta").set("title", title);
        projection = projectBoard(doc);
        snapshot = Buffer.from(Y.encodeStateAsUpdate(doc));
      } finally {
        doc.destroy();
      }

      const origin = {
        versionId: version.id,
        versionName: version.name,
        savedAt: new Date(version.created_at).toISOString(),
      };
      const { rows: created } = await client.query(
        `insert into boards
           (id, title, icon, org_id, team_id, owner_id, created_by, visibility, snapshot,
            snapshot_through, versions_enabled, version_origin)
         values ($1, $2, $3, $4, $5, $6, $6, 'private', $7, 0, false, $8::jsonb)
         returning id, title`,
        [
          newId,
          title,
          version.icon ?? "",
          version.org_id,
          version.team_id,
          ownerId,
          snapshot,
          JSON.stringify(origin),
        ],
      );
      const slug = await insertCurrentAddress(client, { boardId: newId, title });
      // The version's document is not the source room's projection. Write the mirror
      // from the snapshot itself, by the same upserts a live room uses.
      await this.upsertWidgets(client, newId, projection.widgets);
      await this.upsertKanbanColumns(client, newId, projection.kanban.columns);
      await this.upsertKanbanSwimlanes(client, newId, projection.kanban.swimlanes);
      await this.upsertKanbanCards(client, newId, projection.kanban.cards);

      // Members keep the access they had on the source room; the public link is never
      // copied (ADR-083, ADR-333).
      await client.query(
        `insert into board_grants (board_id, subject_type, subject_id, role, granted_by)
         select $1, subject_type, subject_id, role, granted_by
           from board_grants where board_id = $2`,
        [newId, sourceBoardId],
      );

      await client.query(
        "update board_version_copies set board_id = $2 where id = $1",
        [claimed.rows[0].id, newId],
      );
      await client.query("commit");
      return {
        board: { id: created[0].id, title: created[0].title, slug },
        reused: false,
        version: versionRow(version),
      };
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  },
};
