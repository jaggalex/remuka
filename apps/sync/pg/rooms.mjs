/**
 * Room lifecycle: bind, flush, project, compact (ADR-016, ADR-148).
 *
 * The log is the source of truth and the projection is a disposable mirror. A command's
 * 200 waits for `flushLog`, so these methods are also the durability boundary.
 */
import { Y } from "../y.mjs";
import { diffRows, projectBoard } from "../project.mjs";
import { currentTenant } from "../tenant.mjs";
import { applyStored } from "../early-edits.mjs";
import { queueRoomProjection } from "./room-projection-recovery.mjs";
import { readStoredProjection, writeProjectionChanges } from "./room-projection.mjs";

const PROJECTION_DEBOUNCE_MS = 1500;
const LOG_FLUSH_MS = 800;
const COMPACT_AFTER_UPDATES = 200;
const WRITE_TIMEOUT_MS = 10_000;
/** Keep each flush bounded even when a failed database has accumulated updates. */
const MAX_LOG_BATCH = 1000;

function projectionChanges(previous, next) {
  const widgetDiff = diffRows(previous.widgets, next.widgets, (row) => row.id);
  const columnDiff = diffRows(
    previous.kanban.columns,
    next.kanban.columns,
    (row) => `${row.kanbanId}|${row.id}`,
  );
  const swimlaneDiff = diffRows(
    previous.kanban.swimlanes,
    next.kanban.swimlanes,
    (row) => `${row.kanbanId}|${row.id}`,
  );
  const cardDiff = diffRows(
    previous.kanban.cards,
    next.kanban.cards,
    (row) => `${row.kanbanId}|${row.cardId}`,
  );
  return { widgetDiff, columnDiff, swimlaneDiff, cardDiff };
}

export const roomMethods = {
/**
 * Serialize every operation that changes a board's room: load, teardown, replacement.
 *
 * A board is opened from two directions — the browser's socket and an HTTP route — and
 * a reload tears the old room down while the next one is being built. Each of those used
 * to read `rooms` and then `await` the database, so two callers could both decide the
 * room was missing and build rival documents, each with its own projection pass. The
 * queue is a promise chain per board id: the second caller waits for the first result
 * and then sees the room it created (ADR-148). No timer, no polling.
 */
withRoomLock(docName, run) {
  this.roomLocks ??= new Map();
  const previous = this.roomLocks.get(docName) ?? Promise.resolve();
  const result = previous.then(run, run);
  // The chain must survive a rejection: the next caller queued on it still has to run.
  const tail = result.then(
    () => {},
    () => {},
  );
  this.roomLocks.set(docName, tail);
  void tail.then(() => {
    if (this.roomLocks.get(docName) === tail) this.roomLocks.delete(docName);
  });
  return result;
},

/**
 * Bind the room a socket will edit. The socket's document owns the room; a concurrent
 * HTTP load waits for this one instead of building a rival (ADR-148).
 *
 * The room counts as unsaved from the first moment: an edit may already be in the document,
 * and it is acknowledged only from the log (ADR-369).
 */
async bindState(docName, ydoc) {
  this.loadingRooms.set(docName, (this.loadingRooms.get(docName) ?? 0) + 1);
  try {
    await this.loadRoom(docName, ydoc);
  } finally {
    const left = this.loadingRooms.get(docName) - 1;
    if (left) this.loadingRooms.set(docName, left);
    else this.loadingRooms.delete(docName);
  }
  // Without an early edit no flush will come to answer those who asked meanwhile.
  if (!this.hasPendingWrites(docName)) this.reportPersisted(docName);
},

/** Tell the sockets of a room that what they sent is in the log. */
reportPersisted(docName) {
  // A flush of the previous document says nothing about the one still loading.
  if (this.loadingRooms.has(docName)) return;
  try {
    this.onPersisted?.(docName);
  } catch (error) {
    this.log.error(`[sync] persistence listener failed for ${docName}:`, error.message);
  }
},

/**
 * The one load of a room. Returns the document that now owns the room: the caller's own
 * (`bindState`) or the one already bound (`roomDocument`). A second caller with no
 * document of its own gets the existing room instead of loading another copy.
 */
async loadRoom(docName, provided = null) {
  return this.withRoomLock(docName, async () => {
    const current = this.rooms.get(docName);
    if (current && (!provided || current.ydoc === provided)) return current.ydoc;

    if (current) {
      // A room can be torn down and rebuilt while a previous document instance still
      // has buffered updates. Flushing the old instance first keeps them from being
      // stranded — nothing else would ever write them.
      this.log.log(`[sync] ${docName}: new document instance, flushing the previous one`);
      await this.releaseRoom(current);
    }

    const ydoc = provided ?? new Y.Doc();
    // HTTP and workers can open a room before its first socket. Use their verified
    // tenant for the detached load and keep it for the room's subsequent timers.
    const orgId = currentTenant()?.orgId;
    const state = await this.withRoomTenant(docName, () => this.readRoomInTenant(docName), orgId);
    if (orgId) this.noteRoomTenant(docName, orgId);
    // No await from here on: an edit between the two calls would be seen by neither.
    const early = applyStored(ydoc, state.stored);
    this.attachRoom(docName, ydoc, state.revision);
    if (early) {
      const room = this.rooms.get(docName);
      room.pendingUpdates.push(Buffer.from(early));
      this.scheduleLogFlush(room);
    }
    return ydoc;
  });
},

/** Read the snapshot and the log into a fresh document, inside the room's tenant context. */
async loadRoomStateInTenant(docName, ydoc) {
  const state = await this.readRoomInTenant(docName);
  for (const update of state.stored) Y.applyUpdate(ydoc, update);
  return state.revision;
},

/** The stored updates of a room, the snapshot first, and the revision they stand at. */
async readRoomInTenant(docName) {
  const state = await this.readRoomStateInTenant(docName);
  if (!state) {
    // Unknown rooms must never become ownerless shells (ADR-174).
    throw new Error(`room ${docName} does not exist`);
  }
  const stored = state.snapshot?.length ? [state.snapshot, ...state.updates] : state.updates;
  this.log.log(`[sync] loaded ${docName} (snapshot${state.snapshot?.length ? "" : ": none"}, ${state.updates.length} updates)`);
  return { stored, revision: BigInt(state.room_revision) };
},

async readRoomStateInTenant(docName) {
  const client = await this.pool.connect();
  try {
    // Snapshot and log must be read as one consistent state. A teardown of the previous
    // document (`writeState` after the last socket closes, which is every reload) folds
    // the log into the snapshot and deletes the folded rows; two separate reads could
    // take the old snapshot and then find the log already empty — an empty room that
    // projected itself over the stored board. One statement cannot straddle a commit.
    const { rows: [board] } = await client.query(
      `select b.snapshot, b.room_revision, array(
                select u.update from board_updates u where u.board_id = b.id order by u.id
              ) as updates
         from boards b where b.id = $1`,
      [docName],
    );

    return board ?? null;
  } finally {
    client.release();
  }
},

/** Create the room object for a loaded document and start its timers. */
attachRoom(docName, ydoc, revision = 0n) {
  const room = {
    docName,
    ydoc,
    revision,
    pendingUpdates: [],
    writing: false,
    writingSince: 0,
    logTimer: null,
    projectionTimer: null,
    projection: { title: "", widgets: [], kanban: { columns: [], swimlanes: [], cards: [] } },
    logWriting: false,
    fullRefresh: true,
    /** Shared in-flight teardown, so a reload and the closing socket cannot run two. */
    teardown: null,
    /** A retired room may not write the mirror again (ADR-148). */
    retired: false,
    handlers: null,
  };
  this.rooms.set(docName, room);

  /**
   * The projection is a passive mirror, so it can be stale: a room may have been
   * written to the log or the snapshot after the last projection pass (for
   * example during a shutdown), and nothing would notice on load. The first
   * refresh after opening a room therefore rewrites it wholesale, which makes
   * "the database matches the document" true again. Subsequent refreshes diff.
   */
  try {
    room.projection = projectBoard(ydoc);
  } catch (error) {
    // The mirror must not decide whether a board opens: the log still holds the document
    // and the first refresh below rewrites the mirror anyway (ADR-160).
    this.log.error(`[sync] projection read failed for ${docName}:`, error.message);
  }
  room.fullRefresh = true;

  const onUpdate = (update, origin) => {
    if (process.env.REMO_DEBUG) {
      this.log.log(
        `[debug] update on ${docName}: ${update.length}B origin=${String(origin)} widgets=${ydoc.getMap("widgets").size} kanbans=${ydoc.getMap("kanbans").size}`,
      );
    }
    if (origin === DURABLE_IMPORT) {
      this.scheduleProjection(room);
      return;
    }
    room.pendingUpdates.push(Buffer.from(update));
    this.scheduleLogFlush(room);
    this.scheduleProjection(room);
  };

  const onDestroy = () => {
    // `writeState` itself checks that this document still owns the room.
    this.runInBackground(docName, "teardown", () => this.writeState(docName, ydoc));
  };

  room.handlers = { update: onUpdate, destroy: onDestroy };
  ydoc.on("update", onUpdate);
  ydoc.on("destroy", onDestroy);

  // Reconcile immediately: the mirror may have missed writes that only reached
  // the log or the snapshot, and nothing else would ever notice.
  this.scheduleProjection(room);
},

/** The room still owns the mirror and is not on its way out. */
isCurrentRoom(room) {
  return !room.retired && this.rooms.get(room.docName) === room;
},

/** Nothing awaits a timer or a `destroy` event, so its rejection would end the process. */
runInBackground(docName, what, work) {
  work().catch((error) => {
    this.metrics?.inc("remo_store_write_errors_total");
    this.log.error(`[sync] ${what} failed for ${docName}:`, error.message);
  });
},

scheduleLogFlush(room) {
  if (room.logTimer) return;
  room.logTimer = setTimeout(() => {
    room.logTimer = null;
    this.runInBackground(room.docName, "log flush", () => this.flushLog(room));
  }, LOG_FLUSH_MS);
},

scheduleProjection(room) {
  if (room.projectionTimer) return;
  room.projectionTimer = setTimeout(() => {
    room.projectionTimer = null;
    this.runInBackground(room.docName, "projection", () => this.refreshProjection(room));
  }, PROJECTION_DEBOUNCE_MS);
},

async flushLog(room) {
  return this.withRoomTenant(room.docName, () => this.flushLogInTenant(room));
},

async flushLogInTenant(room) {
  if (this.isBusy(room) || room.logWriting) {
    // Keep the retry timer even if projection never reaches its completion path.
    this.scheduleLogFlush(room);
    return;
  }
  if (!room.pendingUpdates.length) return;
  room.logWriting = true;
  const batch = room.pendingUpdates.splice(0, MAX_LOG_BATCH);
  try {
    const revision = await appendRoomBatch(this.pool, room.docName, batch);
    // A gap can contain another process's updates, even when our own batch is durable.
    if (room.revision + 1n === revision) room.revision = revision;
  } catch (error) {
    // Put the batch back so a later flush can retry, and keep serving clients.
    room.pendingUpdates.unshift(...batch);
    this.metrics?.inc("remo_store_write_errors_total");
    this.log.error(`[sync] failed to log updates for ${room.docName}:`, error.message);
    this.scheduleLogFlush(room);
    return;
  } finally {
    room.logWriting = false;
  }

  this.metrics?.inc("remo_store_writes_total", undefined, batch.length);

  try {
    const { rows } = await this.pool.query(
      "select count(*)::int as pending from board_updates where board_id = $1",
      [room.docName],
    );
    if (rows[0].pending >= COMPACT_AFTER_UPDATES) await this.compact(room);
  } catch (error) {
    // The batch is already durable, so the acknowledgement below is still true. The next
    // flush counts again.
    this.log.error(`[sync] compaction check failed for ${room.docName}:`, error.message);
  }

  if (room.pendingUpdates.length > 0) {
    // Updates arrived during the insert; keep them for the next batch instead of
    // acknowledging a write that is not on disk yet.
    this.scheduleLogFlush(room);
    return;
  }
  // Another flush may have drained the queue while the compaction check awaited SQL.
  // Only that flush can acknowledge the batch it still holds.
  if (room.logWriting) return;
  this.reportPersisted(room.docName);
},

beginWrite(room, what) {
  if (room.writing) {
    if (Date.now() - room.writingSince < WRITE_TIMEOUT_MS) return false;
    this.log.error(
      `[sync] ${what} for ${room.docName} was stuck for ${Date.now() - room.writingSince}ms; recovering`,
    );
  }
  room.writing = true;
  room.writingSince = Date.now();
  return true;
},

isBusy(room) {
  if (!room.writing) return false;
  if (Date.now() - room.writingSince < WRITE_TIMEOUT_MS) return true;
  this.log.error(`[sync] clearing a stuck write flag on ${room.docName}`);
  room.writing = false;
  return false;
},

async refreshProjection(room) {
  return this.withRoomTenant(room.docName, () => this.refreshProjectionInTenant(room));
},

async refreshProjectionInTenant(room) {
  // A retired room (its reload replaced it) must not write the mirror: its document is
  // older than the one that owns the room now (ADR-148).
  if (!this.isCurrentRoom(room)) return;
  if (room.teardown) return;
if (!this.beginWrite(room, "projection")) return;
const projectedRevision = room.revision;
  let next;
  let previous;
  try {
    next = projectBoard(room.ydoc);
    previous = room.projection;
  } catch (error) {
    room.writing = false;
    this.log.error(`[sync] projection read failed for ${room.docName}:`, error.message);
    return;
  }
  if (process.env.REMO_DEBUG) {
    this.log.log(
      `[debug] projecting ${room.docName}: widgets=${next.widgets.length} columns=${next.kanban.columns.length} cards=${next.kanban.cards.length} (doc widgets=${room.ydoc.getMap("widgets").size})`,
    );
  }

  if (room.fullRefresh) {
    // Drop and rewrite inside the same transaction, so the mirror cannot keep a
    // row the document no longer has.
    await this.fullProjection(room, next, projectedRevision);
    return;
  }

  const changes = projectionChanges(previous, next);
  const { widgetDiff, cardDiff } = changes;

  let client;
  try {
    client = await this.pool.connect();
    await client.query("begin");
    if (!await this.isProjectionCurrent(client, room, projectedRevision)) {
      await client.query("rollback");
      room.fullRefresh = true;
      return;
    }

    await writeProjectionChanges(this, client, room, next, changes);
    // The room may have been replaced while this pass waited on the database. Its
    // document is older than the one that owns the mirror now, so drop the work
    // instead of writing it (ADR-148).
    if (!this.isCurrentRoom(room)) {
      await client.query("rollback");
      return;
    }
    await client.query("commit");

    room.projection = next;
    const changed =
      widgetDiff.inserted.length +
      widgetDiff.updated.length +
      widgetDiff.removed.length +
      cardDiff.inserted.length +
      cardDiff.updated.length +
      cardDiff.removed.length;
    if (changed > 0) {
      this.metrics?.inc("remo_store_projection_writes_total");
      this.log.log(`[sync] projected ${room.docName} (${changed} row change(s))`);
    }
  } catch (error) {
    await client?.query("rollback").catch(() => {});
    this.log.error(`[sync] projection failed for ${room.docName}:`, error.message);
  } finally {
    client?.release();
    room.writing = false;
  }
},

/**
 * Rewrite the mirror from the document (first pass after a load, and every teardown).
 *
 * Idempotent on purpose (ADR-148): rows the document no longer has are removed by
 * absence, and every other row is an upsert. Two writers of the same board — a rival
 * room, a second sync process, a replay after a crash — therefore converge on the
 * document instead of failing on `widgets_pkey` or on a partially rewritten table.
 */
async fullProjection(room, next, projectedRevision) {
  let client;
  try {
    client = await this.pool.connect();
    await client.query("begin");
    if (!await this.isProjectionCurrent(client, room, projectedRevision)) {
      await client.query("rollback");
      room.fullRefresh = true;
      return;
    }

    await client.query(
      "delete from widgets where board_id = $1 and not (id = any($2::text[]))",
      [room.docName, next.widgets.map((row) => row.id)],
    );
    await this.upsertWidgets(client, room.docName, next.widgets);

    await client.query(
      `delete from kanban_columns c
        where c.board_id = $1
          and not exists (
            select 1 from unnest($2::text[], $3::text[]) as keep(kanban_id, id)
             where keep.kanban_id = c.kanban_id and keep.id = c.id
          )`,
      [
        room.docName,
        next.kanban.columns.map((row) => row.kanbanId),
        next.kanban.columns.map((row) => row.id),
      ],
    );
    await this.upsertKanbanColumns(client, room.docName, next.kanban.columns);

    await client.query(
      `delete from kanban_swimlanes s
        where s.board_id = $1
          and not exists (
            select 1 from unnest($2::text[], $3::text[]) as keep(kanban_id, id)
             where keep.kanban_id = s.kanban_id and keep.id = s.id
          )`,
      [
        room.docName,
        next.kanban.swimlanes.map((row) => row.kanbanId),
        next.kanban.swimlanes.map((row) => row.id),
      ],
    );
    await this.upsertKanbanSwimlanes(client, room.docName, next.kanban.swimlanes);

    await client.query(
      `delete from kanban_cards c
        where c.board_id = $1
          and not exists (
            select 1 from unnest($2::text[], $3::text[]) as keep(kanban_id, card_id)
             where keep.kanban_id = c.kanban_id and keep.card_id = c.card_id
          )`,
      [
        room.docName,
        next.kanban.cards.map((row) => row.kanbanId),
        next.kanban.cards.map((row) => row.cardId),
      ],
    );
    await this.upsertKanbanCards(client, room.docName, next.kanban.cards);

    await client.query(
      `update boards
          set title = coalesce(nullif($2, ''), title), updated_at = now()
        where id = $1`,
      [room.docName, next.title ?? ""],
    );
    if (!this.isCurrentRoom(room)) {
      await client.query("rollback");
      return;
    }
    await client.query("commit");

    room.projection = next;
    room.fullRefresh = false;
    this.metrics?.inc("remo_store_projection_writes_total");
    this.log.log(
      `[sync] reconciled ${room.docName} with the database (${next.widgets.length} widgets)`,
    );
  } catch (error) {
    await client?.query("rollback").catch(() => {});
    this.log.error(`[sync] full projection failed for ${room.docName}:`, error.message);
  } finally {
    client?.release();
    room.writing = false;
  }
},

/** Rows of `widgets` for one board; every column the read path needs. */
async upsertWidgets(client, boardId, rows) {
  const batchSize = 250;
  const maxBatchBytes = 8 * 1024 * 1024;
  for (let offset = 0; offset < rows.length;) {
    const params = [boardId];
    const tuples = [];
    let bytes = 0;
    for (; tuples.length < batchSize && offset < rows.length; offset++) {
      const row = rows[offset];
      const values = [
        row.id, row.type, row.parentId, row.x, row.y, row.width, row.height, row.title,
        row.content, row.fillColor, row.cardTheme, row.rotation ?? 0,
        row.props ? JSON.stringify(row.props) : null,
      ];
      // Three bytes per UTF-16 code unit bounds UTF-8. Leave room for parameter framing.
      const rowBytes = values.reduce((total, value) =>
        total + (typeof value === "string" ? 4 + value.length * 3 : 32), 0);
      // A large row keeps the existing singleton write path.
      if (tuples.length && bytes + rowBytes > maxBatchBytes) break;
      const first = params.length + 1;
      const placeholders = values.map((_, index) => "$" + (first + index));
      params.push(...values);
      tuples.push("($1," + placeholders.join(",") + ",now())");
      bytes += rowBytes;
    }
    await client.query(
      `insert into widgets (board_id, id, type, parent_id, x, y, width, height, title,
                            content, fill_color, card_theme, rotation, props, updated_at)
       values ${tuples.join(",\n")}
       on conflict (board_id, id) do update set
         type = excluded.type, parent_id = excluded.parent_id, x = excluded.x, y = excluded.y,
         width = excluded.width, height = excluded.height, title = excluded.title,
         content = excluded.content, fill_color = excluded.fill_color,
         card_theme = excluded.card_theme, rotation = excluded.rotation,
         props = excluded.props, updated_at = now()`,
      params,
    );
  }
},

async upsertKanbanColumns(client, boardId, rows) {
  for (const row of rows) {
    await client.query(
      `insert into kanban_columns (board_id, kanban_id, id, title, accent, width, wip_limit, position)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (board_id, kanban_id, id) do update set
         title = excluded.title, accent = excluded.accent, width = excluded.width,
         wip_limit = excluded.wip_limit, position = excluded.position`,
      [boardId, row.kanbanId, row.id, row.title, row.accent, row.width, row.wipLimit, row.position],
    );
  }
},

async upsertKanbanSwimlanes(client, boardId, rows) {
  for (const row of rows) {
    await client.query(
      `insert into kanban_swimlanes (board_id, kanban_id, id, title, position)
       values ($1,$2,$3,$4,$5)
       on conflict (board_id, kanban_id, id) do update set
         title = excluded.title, position = excluded.position`,
      [boardId, row.kanbanId, row.id, row.title, row.position],
    );
  }
},

async upsertKanbanCards(client, boardId, rows) {
  const batchSize = 250;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    await client.query(
      `insert into kanban_cards (board_id, kanban_id, card_id, column_id, swimlane_id, order_key)
       select $1, card.kanban_id, card.card_id, card.column_id, card.swimlane_id, card.order_key
       from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
         as card(kanban_id, card_id, column_id, swimlane_id, order_key)
       on conflict (board_id, kanban_id, card_id) do update set
         column_id = excluded.column_id, swimlane_id = excluded.swimlane_id,
         order_key = excluded.order_key`,
      [
        boardId,
        batch.map((row) => row.kanbanId),
        batch.map((row) => row.cardId),
        batch.map((row) => row.columnId),
        batch.map((row) => row.swimlaneId),
        batch.map((row) => row.orderKey),
      ],
    );
  }
},

async reconcileRoomProjection(client, room, state) {
  const durable = new Y.Doc();
  try {
    Y.applyUpdate(durable, state);
    const projection = projectBoard(durable);
    const before = await readStoredProjection(client, room.docName, projection);
    await writeProjectionChanges(this, client, room, projection, projectionChanges(before, projection));
  } finally {
    durable.destroy();
  }
},

async isProjectionCurrent(client, room, revision) {
  const { rows: [board] } = await client.query(
    "select room_revision from boards where id = $1 for no key update", [room.docName],
  );
  return Boolean(board && BigInt(board.room_revision) === revision);
},

async compact(room, repairProjection = false, enqueueRepair = false) {
  return this.withRoomTenant(room.docName, () => this.compactInTenant(room, repairProjection, enqueueRepair));
},

async compactInTenant(room, repairProjection, enqueueRepair) {
  // A room that already lost the map is a retired document: its watermark would cover
  // updates that belong to the replacement room and delete them (ADR-128, ADR-148).
  if (!this.isCurrentRoom(room)) return;
  let client;
  try {
    client = await this.pool.connect();
    await client.query("begin");
    const { rows: [board] } = await client.query(
      "select snapshot, snapshot_through from boards where id = $1 for no key update",
      [room.docName],
    );
    if (!board || !this.isCurrentRoom(room)) {
      await client.query("rollback");
      return;
    }
    // Merge exactly the visible rows we retire. A late commit can have a lower
    // sequence id, so readers must also replay every row left in the journal.
    const { rows } = await client.query(
      "delete from board_updates where board_id = $1 returning id, update",
      [room.docName],
    );
    const states = [Y.encodeStateAsUpdate(room.ydoc)];
    if (board.snapshot?.length) states.push(board.snapshot);
    let watermark = BigInt(board.snapshot_through ?? 0);
    for (const row of rows) {
      states.push(row.update);
      if (BigInt(row.id) > watermark) watermark = BigInt(row.id);
    }
    const state = Y.mergeUpdates(states);
    if (repairProjection) await this.reconcileRoomProjection(client, room, state);
    const { rows: [compacted] } = await client.query(
      `update boards
          set snapshot = $2, snapshot_through = $3, updated_at = now(),
              room_revision = room_revision + 1, snapshot_revision = room_revision + 1
        where id = $1
        returning room_revision`,
      [room.docName, Buffer.from(state), watermark.toString()],
    );
    if (enqueueRepair) await queueRoomProjection(client, room.docName);
    await client.query("commit");
    const revision = BigInt(compacted.room_revision);
    if (room.revision + 1n === revision) room.revision = revision;
    this.metrics?.inc("remo_store_compactions_total");
    this.log.log(
      `[sync] compacted ${room.docName} (${state.length} bytes, log through #${watermark})`,
    );
    if (repairProjection) return true;
  } catch (error) {
    await client?.query("rollback").catch(() => {});
    this.log.error(`[sync] compaction failed for ${room.docName}:`, error.message);
  } finally {
    client?.release();
  }
},

/**
 * Flush, project and compact a closing document, and retire its room.
 *
 * y-websocket calls this when the last socket of a document closes and does not await
 * it, so the next page load can bind a replacement meanwhile: the caller is serialized
 * by `withRoomLock`, and the teardown of a room that is no longer the map's own is a
 * no-op (ADR-128, ADR-148).
 */
async writeState(docName, ydoc) {
  // Flush, projection, and compaction each acquire their own tenant connection.
  // Holding one here would consume a pool slot while waiting for the lock and teardown.
  return this.withRoomLock(docName, async () => {
    const room = this.rooms.get(docName);
    if (!room) return;
    // A document that is not the room's own was already replaced by its reload; tearing
    // the current room down here would drop a live room with open sockets.
    if (ydoc && room.ydoc !== ydoc) return;
    await this.releaseRoom(room);
  });
},

/** The teardown body; the caller already holds the room lock. */
async releaseRoom(room) {
  // A teardown starts when the last socket of a document closes, and the next page load
  // can bind its replacement before the teardown finishes. Both callers must share one
  // teardown: a second one would compact the old document after the replacement room has
  // already logged updates, and its watermark would then delete those updates.
  if (room.teardown) return room.teardown;
  room.teardown = (async () => {
    if (room.logTimer) clearTimeout(room.logTimer);
    if (room.projectionTimer) clearTimeout(room.projectionTimer);
    room.logTimer = null;
    room.projectionTimer = null;

    await this.flushLog(room);
    let repaired = await this.compact(room, true);
    if (!repaired && this.isCurrentRoom(room)) repaired = await this.compact(room, true);
    if (!repaired && this.isCurrentRoom(room)) {
      await this.compact(room, false, this.roomProjectionRecoveryEnabled === true);
    }

    // Retire before removing: a projection of this document that is still in flight
    // must roll back instead of writing stale rows over the live mirror.
    room.retired = true;
    if (room.handlers) {
      room.ydoc.off("update", room.handlers.update);
      room.ydoc.off("destroy", room.handlers.destroy);
    }
    // Only remove the room this teardown owns; a replacement may already be in the map,
    // and it already carries the same organisation.
    if (this.rooms.get(room.docName) === room) {
      this.rooms.delete(room.docName);
      this.roomTenants.delete(room.docName);
    }
    this.log.log(`[sync] flushed ${room.docName}`);
  })();

  try {
    await room.teardown;
  } finally {
    room.teardown = null;
  }
},

async flushRoom(docName, deadlineMs = 5000) {
  const room = this.rooms.get(docName);
  if (!room) return false;
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (room.logTimer) {
      clearTimeout(room.logTimer);
      room.logTimer = null;
    }
    await this.flushLog(room);
    if (!room.pendingUpdates.length && !room.logWriting) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}
};

// A backup including routes appends the staged update and the route rows in
// one transaction. Signal the live document only after the commit has succeeded.
export const DURABLE_IMPORT = Symbol("durable room import");

export async function appendRoomBatch(sql, boardId, batch) {
  const { rows: [written] } = await sql.query(
    `with head as (
       update boards set room_revision = room_revision + 1, updated_at = now()
        where id = $1 returning id, room_revision
     ), appended as (
       insert into board_updates (board_id, update, room_revision)
       select id, bytes, room_revision from head cross join unnest($2::bytea[]) as bytes
     )
     select room_revision from head`,
    [boardId, batch],
  );
  if (!written) throw new Error("room disappeared during journal flush");
  return BigInt(written.room_revision);
}
