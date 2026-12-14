import { randomUUID, randomBytes, createHash } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { testDatabaseStore } from "./test-db.mjs";
import { runFeedback } from "./pg/publications.mjs";
import { CommandError } from "./command-error.mjs";

const store = (await testDatabaseStore("tour guest questions"))?.store;
const suite = store ? describe : describe.skip;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => store?.close());

async function fixture() {
  const user = await store.createUser({
    email: randomUUID() + "@example.test",
    name: "Author",
    handle: "test-" + randomUUID().slice(0, 8),
    passwordHash: "fixture",
  });
  const { org } = await store.createOrgWithOwner({
    name: "Team",
    slug: "org-" + randomUUID(),
    userId: user.id,
  });
  const orgId = org.id,
    boardId = randomUUID(),
    publicationId = randomUUID(),
    stepId = randomUUID(),
    key = randomBytes(32).toString("base64url");
  const sql = store.pool;
  await sql.query("update org_policies set tour_publications_enabled=true where org_id=$1", [orgId]);
  await sql.query("insert into boards (id,title,org_id,owner_id) values ($1,'Questions',$2,$3)", [
    boardId,
    orgId,
    user.id,
  ]);
  const snapshot = {
    tour: {
      title: "Original",
      order: [stepId],
      byId: { [stepId]: { title: "Your step", seconds: 4, caption: "First caption" } },
    },
  };
  await sql.query(
    `insert into tour_publications
    (org_id,board_id,publication_id,tour_id,revision,state,expires_at,allow_copy,allow_feedback,snapshot,snapshot_hash,source_hash,key_hash)
    values ($1,$2,$3,$4,$5,'active',now()+interval '1 hour',false,true,$6,'view','source',$7)`,
    [
      orgId,
      boardId,
      publicationId,
      randomUUID(),
      randomUUID(),
      snapshot,
      createHash("sha256").update(key).digest("hex"),
    ],
  );
  const guest = (input, guest = "a", contact, guestExpiresAt) =>
    runFeedback({
      store,
      publicationId,
      guestHash: guest.repeat(64),
      guestExpiresAt,
      input: { key, requestId: randomUUID(), ...input },
      contact,
    });
  const team = (input, contact) =>
    store.withTenant(orgId, () =>
      runFeedback({
        store,
        boardId,
        actorId: user.id,
        input: { requestId: randomUUID(), ...input },
        contact,
      }),
    );
  const ask = { action: "ask", text: "private question A", stepId };
  const close = () => sql.query("select remo_close_release($1)", [publicationId]);
  const count = async () =>
    (
      await sql.query(
        `select
    (select count(*)::int from tour_publications where publication_id=$1) as releases,
    (select count(*)::int from tour_feedback where publication_id=$1) as threads,
    (select count(*)::int from tour_contacts where publication_id=$1) as contacts,
    (select count(*)::int from tour_feedback_receipts where publication_id=$1) as receipts`,
        [publicationId],
      )
    ).rows[0];
  return { sql, orgId, boardId, publicationId, snapshot, guest, team, ask, close, count };
}

suite("guest questions and closed tour retention", () => {
  it("pins private questions to valid instants and fingerprints the offset", async () => {
    const { guest, ask, team } = await fixture();
    for (const offsetMs of [4000, -1, 1.5]) await expect(guest({ ...ask, offsetMs })).rejects.toBeDefined();
    for (const offsetMs of [0, 1000, 3999]) {
      const command = { ...ask, requestId: randomUUID(), offsetMs };
      const { threadId } = await guest(command);
      await expect(guest({ ...command, offsetMs: 20 })).rejects.toMatchObject({ status: 409 });
      expect((await team({ action: "list", threadId })).threads[0].offsetMs).toBe(offsetMs);
    }
  });

  it("serializes retries and limits, binds every thread to a browser, rolls back failed audits", async () => {
    const { guest, ask, team, sql, boardId, count } = await fixture();
    const command = { ...ask, requestId: randomUUID(), name: "Unverified name" };
    const [a, b] = await Promise.all([guest(command), guest(command)]);
    expect(a).toEqual(b);
    const { threadId } = a;
    await expect(guest({ ...command, text: "different" })).rejects.toMatchObject({ status: 409 });
    await expect(guest({ ...ask, stepId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    expect(await guest({ action: "list", threadId }, "b")).toEqual({ threads: [], more: false });
    for (const action of ["reply", "report", "verify", "contact"]) {
      await expect(guest({ action, threadId, text: "Other" }, "b")).rejects.toMatchObject({ status: 404 });
    }
    const result = await Promise.allSettled(Array.from({ length: 6 }, () => guest(ask)));
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(result.filter((r) => r.reason?.status === 429)).toHaveLength(2);
    expect(await count()).toMatchObject({ threads: 5, receipts: 5 });
    expect(await guest(command)).toEqual(a);
    const audit = await sql.query(
      "select * from audit_events where board_id=$1 and action like 'board.feedback.%'",
      [boardId],
    );
    expect(audit.rows).toHaveLength(5);
    expect(JSON.stringify(audit.rows)).not.toMatch(/private question A|Unverified name/);
    vi.spyOn(store, "recordAudit").mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(team({ action: "reply", text: "failed", threadId })).rejects.toThrow("audit unavailable");
    const { threads } = await team({ action: "list", threadId });
    expect(threads[0]).toMatchObject({
      status: "open",
      verified: false,
      stepNumber: 1,
      stepTitle: "Your step",
      name: command.name,
    });
    expect(threads[0].messages).toHaveLength(1);
  });

  it("expires the guest principal, prevents replies and cleans contact secrets before release expiry", async () => {
    const { guest, ask, team, count, sql, orgId, publicationId } = await fixture();
    const cmd = { ...ask, requestId: randomUUID() };
    const expires = new Date(Date.now() + 30_000).toISOString();
    const { threadId } = await guest(cmd, "a", null, expires);
    expect(new Date((await team({ action: "list" })).threads[0].guestExpiresAt).toISOString()).toBe(expires);
    await sql.query(
      `insert into tour_contacts (org_id,publication_id,thread_id,locale,secret,deadline)
      values ($1,$2,$3,'ru','{}',now())`,
      [orgId, publicationId, threadId],
    );
    await sql.query("update tour_feedback set guest_expires_at=now() where thread_id=$1", [threadId]);
    expect((await guest({ action: "list" })).threads).toEqual([]);
    await expect(guest(cmd)).rejects.toMatchObject({ status: 404 });
    await expect(team({ action: "reply", threadId, text: "No delivery" })).rejects.toMatchObject({
      status: 409,
    });
    await store.purgeExpiredPublications();
    expect(await count()).toMatchObject({ threads: 1, contacts: 0, releases: 1 });
  });

  it("retains question history after a policy closure and drops it with its last thread", async () => {
    const { guest, ask, team, count, sql, orgId } = await fixture();
    const { threadId } = await guest(ask);
    await sql.query("update org_policies set tour_publications_enabled=false where org_id=$1", [orgId]);
    await sql.query("update org_policies set tour_publications_enabled=true where org_id=$1", [orgId]);
    await expect(guest({ action: "list" })).rejects.toMatchObject({ status: 404 });
    expect((await team({ action: "list" })).threads[0].closed).toBe(true);
    await team({ action: "delete", threadId });
    expect(await count()).toEqual({ threads: 0, contacts: 0, releases: 0, receipts: 0 });
  });

  it.each(["room", "organization"])(
    "permits privacy cleanup without reopening a frozen %s",
    async (source) => {
      const { guest, ask, team, count, sql, orgId, boardId, publicationId, snapshot, close } =
        await fixture();
      const { threadId } = await guest(ask);
      await guest(ask, "b");
      if (source === "room") await sql.query("update boards set frozen_at=now() where id=$1", [boardId]);
      else await sql.query("update orgs set read_only_at=now() where id=$1", [orgId]);
      await expect(guest({ action: "list" })).rejects.toMatchObject({ status: 404 });
      await expect(team({ action: "reply", threadId, text: "Not allowed" })).rejects.toMatchObject({
        status: 403,
      });
      await expect(team({ action: "hide", threadId })).rejects.toMatchObject({ status: 403 });
      expect((await team({ action: "list" })).threads).toHaveLength(2);
      await close();
      expect(await team({ action: "frame", threadId })).toEqual({ snapshot, changed: true });
      await team({ action: "delete", threadId });
      expect((await team({ action: "list" })).threads).toHaveLength(1);
      await team({ action: "purge", publicationId });
      expect(await count()).toEqual({ threads: 0, contacts: 0, releases: 0, receipts: 0 });
    },
  );

  it("reports, moderates and deletes without restoring the question through a retry", async () => {
    const { guest, ask, team, count } = await fixture();
    const cmd = { ...ask, requestId: randomUUID() };
    const { threadId } = await guest(cmd);
    await team({ action: "reply", threadId, text: "here" });
    expect((await guest({ action: "list" })).threads[0]).toMatchObject({ status: "answered" });
    await guest({ action: "reply", threadId, text: "More" });
    await guest({ action: "report", threadId });
    expect((await team({ action: "list" })).threads[0]).toMatchObject({ reported: true, status: "open" });
    await team({ action: "hide", threadId });
    expect((await guest({ action: "list" })).threads).toEqual([]);
    await expect(guest({ action: "reply", threadId, text: "More" })).rejects.toMatchObject({ status: 404 });
    await team({ action: "delete", threadId });
    await expect(guest(cmd)).rejects.toMatchObject({ status: 404 });
    expect(await count()).toMatchObject({ threads: 0 });
  });

  it("deduplicates failed verification attempts and purges contacts and queued mail on closure", async () => {
    const { guest, ask, team, count, close, sql, orgId, publicationId, snapshot } = await fixture();
    vi.stubEnv("REMO_KEK", randomBytes(32).toString("base64"));
    const { threadId } = await guest(ask);
    await sql.query(
      `insert into tour_contacts (org_id,publication_id,thread_id,locale,secret,deadline)
      values ($1,$2,$3,'ru','{}',now())`,
      [orgId, publicationId, threadId],
    );
    await sql.query(
      `insert into mail_outbox(template,locale,to_email,params) values ('tour_code','ru','',$1)`,
      [{ threadId }],
    );
    const invalid = vi.fn(async () => new CommandError("INVALID_CODE", "invalid code"));
    const verify = { action: "verify", threadId, code: "123456", requestId: randomUUID() };
    expect(await guest(verify, "a", invalid)).toMatchObject({ code: "INVALID_CODE" });
    expect(await guest(verify, "a", invalid)).toMatchObject({ code: "INVALID_CODE" });
    expect(invalid).toHaveBeenCalledTimes(1);
    await expect(team({ action: "purge", publicationId })).rejects.toMatchObject({ status: 409 });
    await close();
    expect(await count()).toEqual({ releases: 1, threads: 1, contacts: 0, receipts: 0 });
    expect(
      (await sql.query("select 1 from mail_outbox where params->>'threadId'=$1", [threadId])).rowCount,
    ).toBe(0);
    await expect(guest({ action: "list" })).rejects.toMatchObject({ status: 404 });
    await expect(team({ action: "reply", threadId, text: "too late" })).rejects.toMatchObject({
      status: 404,
    });
    expect(await team({ action: "frame", threadId })).toEqual({ snapshot, changed: true });
    const { threads } = await team({ action: "list" });
    expect(threads[0].closed).toBe(true);
    expect(Math.abs(new Date(threads[0].deleteAt).getTime() - Date.now() - 30 * 86400000)).toBeLessThan(5000);
    await close();
    expect((await team({ action: "list" })).threads[0].deleteAt).toEqual(threads[0].deleteAt);
    await team({ action: "purge", publicationId });
    expect(await count()).toEqual({ releases: 0, threads: 0, contacts: 0, receipts: 0 });
  });

  it("starts retention at expiry, not at a delayed cleanup pass, and excludes overdue rows before purge", async () => {
    const { guest, ask, team, count, sql, publicationId } = await fixture();
    const { threadId } = await guest(ask);
    await sql.query(
      "update tour_publications set expires_at=now()-interval '29 days' where publication_id=$1",
      [publicationId],
    );
    const thread = (await team({ action: "list" })).threads[0];
    expect(thread.closed).toBe(true);
    await store.purgeExpiredPublications();
    expect((await team({ action: "list" })).threads[0].deleteAt).toEqual(thread.deleteAt);
    await sql.query("update tour_publications set delete_at=now() where publication_id=$1", [publicationId]);
    expect((await team({ action: "list" })).threads).toEqual([]);
    await expect(team({ action: "frame", threadId })).rejects.toMatchObject({ status: 404 });
    await store.purgeExpiredPublications();
    await store.purgeExpiredPublications();
    expect(await count()).toEqual({ releases: 0, threads: 0, contacts: 0, receipts: 0 });
  });
});
