import { Y } from "../y.mjs";

export async function queueRoomProjection(client, boardId) {
  await client.query(
    `insert into room_projection_jobs (board_id, org_id)
       select id, org_id from boards where id = $1 and org_id is not null
     on conflict (board_id) do update set attempts = 0, retry_at = clock_timestamp()`,
    [boardId],
  );
}

async function repair(store, { board_id: boardId, org_id: orgId }) {
  await store.withRoomTenant(boardId, async () => {
    const client = await store.pool.connect();
    try {
      await client.query("begin");
      // The closing transaction locks the board before it writes the job.
      const { rows: [board] } = await client.query(
        "select snapshot from boards where id = $1 for no key update skip locked", [boardId],
      );
      const job = board && (await client.query(
        `select attempts from room_projection_jobs
          where board_id = $1 and retry_at <= clock_timestamp() for update`, [boardId],
      )).rows[0];
      if (!job) {
        await client.query("rollback");
        return;
      }

      await client.query("savepoint repair_projection");
      try {
        const { rows } = await client.query(
          "select update from board_updates where board_id = $1 order by id", [boardId],
        );
        const updates = rows.map((row) => row.update);
        if (board.snapshot?.length) updates.unshift(board.snapshot);
        await store.reconcileRoomProjection(client, { docName: boardId }, Y.mergeUpdates(updates));
        await client.query("delete from room_projection_jobs where board_id = $1", [boardId]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback to savepoint repair_projection");
        const delay = 500 * 2 ** Math.min(job.attempts, 2);
        await client.query(
          `update room_projection_jobs
              set attempts = least(attempts + 1, 8),
                  retry_at = clock_timestamp() + $2 * interval '1 millisecond'
            where board_id = $1`, [boardId, delay],
        );
        await client.query("commit");
        store.log.error("[sync] room projection recovery will retry:", error.message);
      }
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }, orgId);
}

export function startRoomProjectionRecovery(store) {
  if (!store.pool || process.env.REMO_ROOM_PROJECTION_RECOVERY !== "1") return;
  store.roomProjectionRecoveryEnabled = true;
  let active;
  let stopped = false;
  const timer = setInterval(() => {
    if (active) return;
    active = (async () => {
      const { rows } = await store.pool.query("select * from remo_due_room_projection_jobs()");
      for (const candidate of rows) {
        if (stopped) break;
        await repair(store, candidate);
      }
    })().catch((error) => {
      store.log.error("[sync] room projection recovery tick failed:", error.message);
    }).finally(() => { active = undefined; });
  }, 250).unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
