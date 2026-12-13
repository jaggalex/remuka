import { randomUUID } from "node:crypto";
import { withBoardLock } from "./commands-api.mjs";
import { CommandError } from "./command-error.mjs";
import { Y } from "./y.mjs";
import { applyBoardBackup } from "./backup-restore.mjs";
import { appendRoomBatch, DURABLE_IMPORT } from "./pg/rooms.mjs";
import { checkTourTargets } from "./tour-validation.mjs";

function conflict() {
  throw new CommandError("ROOM_CHANGED", "the room changed during restore", 409);
}

function stageImport(doc, bundle, fileIds) {
  const staged = new Y.Doc();
  try {
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(doc));
    const updates = [];
    staged.on("update", (update) => updates.push(Buffer.from(update)));
    const applied = applyBoardBackup(staged, bundle, { fileIds });
    for (const tour of bundle.tours.items) checkTourTargets(tour, staged.getMap("widgets"));
    return { updates, applied };
  } finally {
    staged.destroy();
  }
}

// The room lifecycle lock pins this document and the command lock serializes saves.
// No browser sees a tentative replacement while the audit or DB can still fail.
export async function importTourBackup({
  store, boardId, orgId, actorId, doc, bundle, fileIds, getAccess, finish,
}) {
  return store.withTenant(orgId, () => withBoardLock(boardId, () => store.withRoomLock(boardId, async () => {
    const room = store.rooms.get(boardId);
    if (!room || room.ydoc !== doc || !await store.flushRoom(boardId)) conflict();
    const { updates, applied } = stageImport(doc, bundle, fileIds);
    const sql = store.pool;
    let revision;
    await sql.query("begin");
    try {
      const { rows: [head] } = await sql.query(
        "select room_revision from boards where org_id=$1 and id=$2 for update", [orgId, boardId],
      );
      if (!head || BigInt(head.room_revision) !== room.revision) conflict();
      const access = await getAccess();
      const caps = access?.resolved.access.capabilities;
      if (access?.session?.user?.id !== actorId || !caps?.includes("board.edit")) {
        throw new CommandError("FORBIDDEN", "room edit rights required", 403);
      }
      // Retire the old ids so neither old links nor stale requests can revive them.
      await sql.query(
        `update board_tours set body=null, retired_steps='{}', revision=gen_random_uuid()
          where org_id=$1 and board_id=$2 and body is not null`, [orgId, boardId],
      );
      for (const { revision: fresh, ...body } of bundle.tours.items) {
        await sql.query(
          "insert into board_tours(org_id, board_id, tour_id, revision, body) values($1,$2,$3,$4,$5)",
          [orgId, boardId, body.tourId, fresh, body],
        );
      }
      revision = updates.length ? await appendRoomBatch(sql, boardId, updates) : room.revision;
      await finish(applied, caps.includes("board.manage"), sql);
      await store.recordAudit({
        actorId, orgId, boardId, action: "board.tour.restore", requestId: randomUUID(),
        after: { tours: bundle.tours.items.length },
      });
      if (room.pendingUpdates.length || room.logWriting || doc.isDestroyed) conflict();
      await sql.query("commit");
    } catch (error) {
      await sql.query("rollback");
      throw error;
    }
    room.revision = revision;
    for (const update of updates) Y.applyUpdate(doc, update, DURABLE_IMPORT);
    return applied;
  })));
}
