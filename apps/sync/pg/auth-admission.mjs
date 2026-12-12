import { hashToken } from "../iam.mjs";
import { withoutTenant } from "../tenant.mjs";

const nextSweepByStore = new WeakMap();

function pruneExpired(store) {
  const now = Date.now();
  if ((nextSweepByStore.get(store) ?? 0) > now) return;
  nextSweepByStore.set(store, now + 30_000);
  void withoutTenant(() => store.pool.query(
    `delete from sync_rate_limits
      where expires_at <= clock_timestamp()
        and key in (select key from sync_rate_limits where expires_at <= clock_timestamp()
                     order by expires_at limit 5000)`,
  )).catch((error) => store.log.error("[sync] could not prune expired auth windows:", error.code ?? error.message));
}

export const authAdmissionMethods = {
  async reserveAuthAttempt(key, { limit, windowMs }) {
    const result = await this.pool.query(
      `insert into sync_rate_limits as bucket (key, used, expires_at)
       select $1, 1, clock_timestamp() + $3 * interval '1 millisecond' where $2::bigint > 0
       on conflict (key) do update set
         used = case when bucket.expires_at <= clock_timestamp() then 1 else bucket.used + 1 end,
         expires_at = case when bucket.expires_at <= clock_timestamp()
           then clock_timestamp() + $3 * interval '1 millisecond' else bucket.expires_at end
       where bucket.expires_at <= clock_timestamp() or bucket.used < $2
       returning used`,
      [hashToken(key), limit, windowMs],
    );
    pruneExpired(this);
    return result.rowCount === 1;
  },

  async clearAuthAttempts(key) {
    await this.pool.query("delete from sync_rate_limits where key = $1", [hashToken(key)]);
  },
};
