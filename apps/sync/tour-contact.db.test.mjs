import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testDatabaseStore } from "./test-db.mjs";
import { kekFromEnv } from "./secrets.mjs";
import { createMailDrain } from "./mail-drain.mjs";
import { deliverTourLetter, feedbackContact, feedbackMailEnabled } from "./tour-contact.mjs";

const store = (await testDatabaseStore("tour guest mail"))?.store;
vi.stubEnv("REMO_KEK", Buffer.alloc(32, 17).toString("base64"));
const config = { driver: "smtp", from: "team@example.test" };
const email = "recipient@example.test";
const fixtures = [];

async function setup() {
  const sql = store.pool;
  const orgId = randomUUID(),
    publicationId = randomUUID(),
    boardId = randomUUID(),
    userId = randomUUID();
  fixtures.push({ orgId, boardId, userId });
  await sql.query(
    "insert into users(id,email,password_hash,name,handle) values ($1,$2,'x','Owner',left($1::uuid::text,20))",
    [userId, userId + "@example.test"],
  );
  await sql.query("insert into orgs(id,name,slug) values ($1,'Team',$2)", [orgId, orgId]);
  await sql.query("insert into org_policies(org_id,tour_publications_enabled) values ($1,true)", [orgId]);
  await sql.query("insert into boards(id,org_id,owner_id) values($1,$2,$3)", [boardId, orgId, userId]);
  await sql.query(
    `insert into tour_publications
    (publication_id,org_id,board_id,tour_id,revision,state,expires_at,allow_copy,allow_feedback,snapshot,snapshot_hash,source_hash,key_hash)
    values ($1,$2,$3,gen_random_uuid(),gen_random_uuid(),'active',now()+interval '1 day',false,true,'{}','hash','source','SECRET_LINK')`,
    [publicationId, orgId, boardId],
  );
  const thread = async () => {
    const threadId = randomUUID();
    await sql.query(
      `insert into tour_feedback
      (org_id,publication_id,thread_id,guest_hash,step_id,name,messages)
      values ($1,$2,$3,'guest',gen_random_uuid(),'PRIVATE_NAME','[{"text":"PRIVATE_QUESTION"}]')`,
      [orgId, publicationId, threadId],
    );
    const run = (action, overrides = {}, mailConfig = config) =>
      feedbackContact({
        store,
        sql,
        orgId,
        publicationId,
        threadId,
        mailConfig,
        input: { action, locale: "en", ...overrides },
      });
    const queued = async () =>
      (
        await sql.query("select * from mail_outbox where params->>'threadId'=$1 and sent_at is null", [
          threadId,
        ])
      ).rows;
    const state = async () =>
      (await sql.query("select * from tour_contacts where thread_id=$1", [threadId])).rows[0];
    return { threadId, run, queued, state };
  };
  const close = () => sql.query("select remo_close_release($1)", [publicationId]);
  return { ...(await thread()), thread, close, sql, publicationId };
}

afterAll(async () => {
  vi.unstubAllEnvs();
  if (!store) return;
  for (const { orgId, boardId, userId } of fixtures) {
    await store.pool.query("delete from boards where id=$1", [boardId]);
    await store.pool.query("delete from orgs where id=$1", [orgId]);
    await store.pool.query("delete from users where id=$1", [userId]);
  }
  await store.close();
});

// Feed only this fixture's lease into the actual worker, with a local collector.
async function drain(rows, options = {}, fail = false) {
  const sent = [];
  const log = { log: vi.fn(), error: vi.fn() };
  const workerStore = Object.assign(Object.create(store), {
    claimMailBatch: async () => rows,
    purgeMailRows: null,
  });
  const driver = {
    async send(message) {
      if (fail) throw Object.assign(new Error("fake failure"), { code: "SEND_FAILED" });
      sent.push(message);
      return { providerId: null };
    },
  };
  const worker = createMailDrain({ store: workerStore, driver, log, config: { ...config, ...options } });
  expect(await worker.drain(), JSON.stringify(log.error.mock.calls)).toBe(rows.length);
  expect(JSON.stringify([...log.log.mock.calls, ...log.error.mock.calls])).not.toMatch(
    /@example|PRIVATE_|SECRET_LINK/,
  );
  return sent;
}

async function deliveredCode(ctx) {
  const [message] = await drain(await ctx.queued());
  expect(message?.to).toBe(email);
  const code = message.text.match(/\b\d{6}\b/)[0];
  expect(message.html).toContain(code);
  expect(JSON.stringify(message)).not.toMatch(/PRIVATE_|SECRET_LINK|#key=/);
  return code;
}

const invalid = { code: "INVALID_CODE" };
describe.skipIf(!store)("guest contacts (ADR-347)", () => {
  it("keeps the address sealed, consumes a code once, and notifies without including content", async () => {
    const ctx = await setup();
    await ctx.run("contact", { email });
    expect(JSON.stringify([await ctx.state(), await ctx.queued()])).not.toContain(email);
    const code = await deliveredCode(ctx);
    expect(await ctx.run("verify", { code })).toEqual({ ok: true });
    expect(await ctx.run("verify", { code })).toMatchObject(invalid);
    expect((await ctx.state()).code_hash).toBeNull();
    await expect(ctx.run("contact", { email: "new@example.test" })).rejects.toMatchObject({ status: 409 });
    await ctx.run("reply", { text: "PRIVATE_ANSWER" });
    const [notice] = await drain(await ctx.queued());
    expect(notice.to).toBe(email);
    expect(notice.text).toContain("original tour link");
    expect(JSON.stringify(notice)).not.toMatch(/PRIVATE_|SECRET_LINK|#key=/);
    expect(notice.text).not.toContain(code);
  });

  it("refuses wrong contact, expires the code and enforces five attempts", async () => {
    const a = await setup(),
      b = await a.thread();
    await a.run("contact", { email });
    const original = await deliveredCode(a);
    await b.run("contact", { email: "someone-else@example.test" });
    const [other] = await drain(await b.queued());
    const second = other.text.match(/\b\d{6}\b/)[0];
    const wrong = second === original ? String((Number(original) + 1) % 1000000).padStart(6, "0") : original;
    for (let i = 0; i < 5; i++) expect(await b.run("verify", { code: wrong })).toMatchObject(invalid);
    expect((await b.state()).attempts).toBe(5);
    expect(await b.run("verify", { code: second })).toMatchObject(invalid);
    await a.sql.query("update tour_contacts set deadline=now() where thread_id=$1", [a.threadId]);
    expect(await a.run("verify", { code: original })).toMatchObject(invalid);
  });

  it("rejects immediate resend and cancels leased letters after replacement and after revocation", async () => {
    const ctx = await setup();
    await ctx.run("contact", { email });
    const old = await ctx.queued();
    await expect(ctx.run("contact", { email })).rejects.toMatchObject({ status: 429 });
    await ctx.sql.query("update tour_contacts set issued_at=now()-interval '2 minutes' where thread_id=$1", [
      ctx.threadId,
    ]);
    await ctx.run("contact", { email });
    expect(await drain(old)).toEqual([]);
    const code = await deliveredCode(ctx);
    expect(await ctx.run("verify", { code })).toEqual({ ok: true });
    await ctx.run("reply");
    const claimed = await ctx.queued();
    expect(claimed).toHaveLength(1);
    await ctx.close();
    expect(await drain(claimed)).toEqual([]);
    expect(await ctx.state()).toBeUndefined();
    expect(await ctx.queued()).toEqual([]);
  });

  it("invalidates a sent code on an address change", async () => {
    const ctx = await setup();
    await ctx.run("contact", { email });
    const code = await deliveredCode(ctx);
    await ctx.sql.query("update tour_contacts set issued_at=now()-interval '2 minutes' where thread_id=$1", [
      ctx.threadId,
    ]);
    await ctx.run("contact", { email: "other@example.test", locale: "ru" });
    // The prior delivery no longer authorizes verification for this thread.
    expect(await ctx.run("verify", { code })).toMatchObject(invalid);
    const [letter] = await drain(await ctx.queued());
    expect(letter.to).toBe("other@example.test");
    expect(letter.text).toContain("Введите код");
    const fresh = letter.text.match(/\b\d{6}\b/)[0];
    expect(await ctx.run("verify", { code: fresh })).toEqual({ ok: true });
  });

  it("does not dispatch a reply after the guest browser session expires", async () => {
    const ctx = await setup();
    await ctx.run("contact", { email });
    expect(await ctx.run("verify", { code: await deliveredCode(ctx) })).toEqual({ ok: true });
    await ctx.run("reply");
    const waiting = await ctx.queued();
    await ctx.sql.query("update tour_feedback set guest_expires_at=now() where thread_id=$1", [ctx.threadId]);
    expect(await drain(waiting)).toEqual([]);
    await ctx.run("reply");
    expect(await ctx.queued()).toHaveLength(1);
  });

  it("does not block revocation on a provider that has already accepted dispatch", async () => {
    const ctx = await setup();
    await ctx.run("contact", { email });
    const [row] = await ctx.queued();
    await deliverTourLetter(store, row, kekFromEnv(), async () => {
      await ctx.close();
    });
    expect(await ctx.state()).toBeUndefined();
  });

  it("retires an unreadable contact without blocking another recipient", async () => {
    const ctx = await setup(),
      another = await ctx.thread();
    await ctx.run("contact", { email });
    await another.run("contact", { email: "second@example.test" });
    await ctx.sql.query("update tour_contacts set secret='{}' where thread_id=$1", [ctx.threadId]);
    const sent = await drain([...(await ctx.queued()), ...(await another.queued())]);
    expect(sent.map((m) => m.to)).toEqual(["second@example.test"]);
    expect((await ctx.queued())[0].last_error).toBe("TOUR_CONTACT_UNREADABLE");
  });

  it("never offers verification without mail and applies stage restrictions to the actual address", async () => {
    const ctx = await setup();
    expect(feedbackMailEnabled(store, null)).toBe(false);
    await expect(ctx.run("contact", { email }, { driver: "disabled" })).rejects.toMatchObject({
      code: "MAIL_DISABLED",
    });
    await expect(ctx.run("contact", { email: "a@example.test,b@example.test" })).rejects.toMatchObject({
      status: 422,
    });
    await ctx.run("contact", { email });
    expect(await drain(await ctx.queued(), { stage: true, externalMail: true, allowRecipients: [] })).toEqual(
      [],
    );
    expect((await ctx.queued())[0].suppressed_at).toBeTruthy();
    const another = await ctx.thread();
    await another.run("contact", { email });
    expect(await drain(await another.queued(), {}, true)).toEqual([]);
    expect((await another.queued())[0].dead_at).toBeTruthy();
    expect((await another.state()).verified_at).toBeNull();
    expect(
      (await ctx.sql.query("select messages from tour_feedback where thread_id=$1", [another.threadId]))
        .rows[0].messages[0].text,
    ).toBe("PRIVATE_QUESTION");
  });
});
