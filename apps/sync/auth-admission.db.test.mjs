import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { hashToken } from "./iam.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const first = (await testDatabaseStore("auth admission primary"))?.store;
const second = (await testDatabaseStore("auth admission peer"))?.store;
afterAll(async () => { await Promise.all([first?.close(), second?.close()]); });

describe.skipIf(!first || !second)("shared authentication windows", () => {
  it("enforces the same last slot across database pools and resets an expired window", async () => {
    const key = randomUUID();
    const options = { limit: 3, windowMs: 60_000 };
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      (index % 2 ? first : second).reserveAuthAttempt(key, options)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(await second.reserveAuthAttempt(key, options)).toBe(false);
    await first.pool.query("update sync_rate_limits set expires_at = now() - interval '1 second' where key = $1",
      [hashToken(key)]);
    expect(await second.reserveAuthAttempt(key, options)).toBe(true);
  });

  it("clears the account window without clearing the independent IP window", async () => {
    const account = randomUUID();
    const ip = randomUUID();
    const options = { limit: 1, windowMs: 60_000 };
    expect(await first.reserveAuthAttempt(account, options)).toBe(true);
    expect(await first.reserveAuthAttempt(ip, options)).toBe(true);
    await second.clearAuthAttempts(account);
    expect(await first.reserveAuthAttempt(account, options)).toBe(true);
    expect(await first.reserveAuthAttempt(ip, options)).toBe(false);
  });
});
