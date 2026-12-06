/**
 * The room address registry (ADR-336).
 *
 * One row per address the installation has ever issued. `retired_at` marks an address
 * the owner replaced; it is never issued again while the installation lives, so a link
 * from an old chat cannot open a different room. A row whose board was deleted keeps
 * its slug as a tombstone as well.
 */
import { addressFor, addressVariants } from "../room-address.mjs";

export async function insertCurrentAddress(client, { boardId, title, bytes }) {
  // The board row is the lock: two callers for one board (a retried create, a seed)
  // serialize instead of racing the current-address index. Callers already hold a
  // transaction; the lock is a no-op outside one.
  await client.query("select id from boards where id = $1 for update", [boardId]);
  const current = await client.query(
    "select slug from board_addresses where board_id = $1 and retired_at is null",
    [boardId],
  );
  if (current.rows[0]) return current.rows[0].slug;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const slug = addressFor(title, bytes);
    // No conflict target: this catches both the slug primary key and the partial
    // current-address index, without aborting the caller's transaction.
    const inserted = await client.query(
      `insert into board_addresses (slug, board_id) values ($1, $2)
       on conflict do nothing
       returning slug`,
      [slug, boardId],
    );
    if (inserted.rows[0]) return inserted.rows[0].slug;
    const winner = await client.query(
      "select slug from board_addresses where board_id = $1 and retired_at is null",
      [boardId],
    );
    if (winner.rows[0]) return winner.rows[0].slug;
  }
  throw new Error(`could not allocate a room address for ${boardId}`);
}

export const roomAddressMethods = {
  /** The public entry's pre-tenant lookup: address to the two keys a request needs. */
  async boardAddressLookup(slug) {
    const { rows } = await this.pool.query(
      "select board_id, org_id from remo_board_address_lookup($1)",
      [String(slug ?? "").toLowerCase()],
    );
    return rows[0] ?? null;
  },

  async getBoardAddress(boardId) {
    const { rows } = await this.pool.query(
      "select slug from board_addresses where board_id = $1 and retired_at is null",
      [boardId],
    );
    return rows[0]?.slug ?? null;
  },

  /** Any row counts, including a retired or tombstoned one: the name is not reusable. */
  async addressTaken(slug) {
    const { rows } = await this.pool.query(
      "select 1 from board_addresses where slug = $1",
      [slug],
    );
    return Boolean(rows[0]);
  },

  /**
   * Replace a room's address in one transaction. The board row is the lock: two changes
   * for one room serialize, and two rooms racing for one name meet the primary key.
   */
  async changeBoardAddress({ boardId, slug }) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const board = await client.query("select id from boards where id = $1 for update", [
        boardId,
      ]);
      if (!board.rows[0]) {
        await client.query("rollback");
        return { missing: true };
      }
      const current = await client.query(
        "select slug from board_addresses where board_id = $1 and retired_at is null for update",
        [boardId],
      );
      const previous = current.rows[0]?.slug ?? null;
      if (previous === slug) {
        await client.query("commit");
        return { slug, previous, unchanged: true };
      }
      const taken = await client.query("select 1 from board_addresses where slug = $1", [slug]);
      if (taken.rows[0]) {
        await client.query("rollback");
        return { conflict: true };
      }
      if (previous) {
        await client.query(
          "update board_addresses set retired_at = now() where board_id = $1 and retired_at is null",
          [boardId],
        );
      }
      await client.query("insert into board_addresses (slug, board_id) values ($1, $2)", [
        slug,
        boardId,
      ]);
      await client.query("commit");
      return { slug, previous };
    } catch (error) {
      await client.query("rollback").catch(() => {});
      if (error?.code === "23505") return { conflict: true };
      throw error;
    } finally {
      client.release();
    }
  },

  /** Up to `count` names that are free now; the caller still validates the chosen one. */
  async freeAddressSuggestions(value, count = 3) {
    const free = [];
    for (const candidate of addressVariants(value, count + 4)) {
      if (free.length >= count) break;
      if (!(await this.addressTaken(candidate))) free.push(candidate);
    }
    return free;
  },
};
