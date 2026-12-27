/**
 * IAM API against a real database (spec/IAM-v1.md §8, §11).
 *
 * The rules are unit-tested in iam.test.mjs; this file proves the wiring: cookies,
 * status codes, tenant isolation, claim and the share/grant path, all through HTTP.
 * Skips when no database is reachable, like the store tests.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { handleIam } from "./iam-api.mjs";
import { testDatabaseStore } from "./test-db.mjs";
import { discoverableBoards } from "./discovery.mjs";
import { Y } from "./y.mjs";

const database = await testDatabaseStore("IAM API");
const store = database?.store ?? null;
const reachable = store !== null;
let server = null;
let base = "";

const suite = reachable ? describe : describe.skip;
const stamp = Date.now();

beforeAll(async () => {
  if (!reachable) return;
  server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (await handleIam({ request, response, url, store })) return;
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "not handled in this test" }));
  });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (store) await store.close();
});

/** A cookie jar per "browser", so sessions do not leak between cases. */
function client() {
  let cookie = "";
  return async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

const email = (tag) => `iam-${tag}-${stamp}@example.com`;
const password = "correct horse battery";

suite("IAM API", () => {
  it("registers, opens a session and gives the account an organisation", async () => {
    const api = client();
    const res = await api("POST", "/auth/register", {
      email: email("owner"),
      password,
      name: "Owner",
    });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email("owner"));
    expect(res.body.org).toBeTruthy();
    expect(res.body.team.name).toBe("General");

    const me = await api("GET", "/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.name).toBe("Owner");
    expect(me.body.orgs).toHaveLength(1);
    expect(me.body.orgs[0].kind).toBe("personal");
  });

  it("keeps theme and language on the account, not the browser", async () => {
    const api = client();
    const registered = await api("POST", "/auth/register", {
      email: email("prefs"),
      password,
      name: "Prefs",
    });
    expect(registered.body.user.preferences).toEqual({ theme: null, lang: null, motion: null });

    const saved = await api("PATCH", "/auth/preferences", { theme: "dark", lang: "ru", motion: true });
    expect(saved.status).toBe(200);
    expect(saved.body.preferences).toEqual({ theme: "dark", lang: "ru", motion: true });
    expect((await api("GET", "/auth/me")).body.user.preferences).toEqual({
      theme: "dark",
      lang: "ru",
      motion: true,
    });

    // A second browser is the same account, so it reads the same values on login.
    const second = client();
    const login = await second("POST", "/auth/login", {
      email: email("prefs"),
      password,
    });
    expect(login.body.user.preferences).toEqual({ theme: "dark", lang: "ru", motion: true });

    // A patch that names only one preference leaves the others alone (ADR-289).
    const partial = await api("PATCH", "/auth/preferences", { lang: "en" });
    expect(partial.body.preferences).toEqual({ theme: "dark", lang: "en", motion: true });

    const badMotion = await api("PATCH", "/auth/preferences", { motion: "calm" });
    expect(badMotion.status).toBe(422);
    expect(badMotion.body.error).toBe("BAD_MOTION");

    const bad = await api("PATCH", "/auth/preferences", { theme: "neon", lang: "ru" });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("BAD_THEME");
  });

  it("lists sessions and revokes one without touching the other", async () => {
    const first = client();
    const registered = await first("POST", "/auth/register", {
      email: email("sessions"),
      password,
      name: "Sessions",
    });
    expect(registered.status).toBe(201);

    const second = client();
    expect(
      (
        await second("POST", "/auth/login", {
          email: email("sessions"),
          password,
        })
      ).status,
    ).toBe(200);

    const list = await first("GET", "/auth/sessions");
    expect(list.status).toBe(200);
    expect(list.body.sessions).toHaveLength(2);
    expect(list.body.sessions.filter((row) => row.current)).toHaveLength(1);

    const other = list.body.sessions.find((row) => !row.current);
    const revoked = await first("DELETE", `/auth/sessions/${other.id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.current).toBe(false);
    expect((await second("GET", "/auth/me")).status).toBe(401);
    expect((await first("GET", "/auth/me")).status).toBe(200);
    expect((await first("GET", "/auth/sessions")).body.sessions).toHaveLength(1);

    const current = list.body.sessions.find((row) => row.current);
    const selfRevoked = await first("DELETE", `/auth/sessions/${current.id}`);
    expect(selfRevoked.status).toBe(200);
    expect(selfRevoked.body.current).toBe(true);
    expect((await first("GET", "/auth/me")).status).toBe(401);
  });

  it("signs out two other devices, keeps this device and audits the count once", async () => {
    const first = client(), second = client(), third = client();
    const address = email("other-devices");
    const account = await first("POST", "/auth/register", { email: address, password, name: "Devices" });
    for (const device of [second, third]) {
      expect((await device("POST", "/auth/login", { email: address, password })).status).toBe(200);
    }
    expect((await first("DELETE", "/auth/sessions?others=1")).body.revoked).toBe(2);
    expect((await first("DELETE", "/auth/sessions?others=1")).body.revoked).toBe(0);
    expect((await first("GET", "/auth/me")).status).toBe(200);
    expect((await second("GET", "/auth/me")).status).toBe(401);
    expect((await third("GET", "/auth/me")).status).toBe(401);
    const { rows } = await store.pool.query(
      "select after from audit_events where actor_id = $1 and action = 'auth.sessions_revoked'",
      [account.body.user.id],
    );
    expect(rows).toEqual([{ after: { count: 2 } }]);
  });

  it("records which session performed an audited action", async () => {
    const api = client();
    const registered = await api("POST", "/auth/register", {
      email: email("audit-session"),
      password,
      name: "Audit session",
    });
    const list = await api("GET", "/auth/sessions");
    const current = list.body.sessions.find((row) => row.current);

    expect((await api("DELETE", `/auth/sessions/${current.id}`)).status).toBe(200);
    // An account-level event has no organisation, so it is not in the per-org journal;
    // the row itself still carries the session that performed it.
    const { rows } = await store.pool.query(
      `select session_id from audit_events
        where action = 'auth.session_revoked' and actor_id = $1
        order by at desc limit 1`,
      [registered.body.user.id],
    );
    expect(rows[0]?.session_id).toBe(current.id);
  });

  it("refuses a duplicate email and a wrong password", async () => {
    const api = client();
    await api("POST", "/auth/register", { email: email("dup"), password, name: "Dup" });

    const duplicate = await client()("POST", "/auth/register", {
      email: email("dup"),
      password,
      name: "Dup",
    });
    expect(duplicate.status).toBe(409);

    const wrong = await client()("POST", "/auth/login", {
      email: email("dup"),
      password: "not the password",
    });
    expect(wrong.status).toBe(401);

    const right = await client()("POST", "/auth/login", { email: email("dup"), password });
    expect(right.status).toBe(200);
  });

  it("locks sign-in for one address and email after ten failures", async () => {
    const address = email("lockout");
    await client()("POST", "/auth/register", { email: address, password, name: "Lockout" });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const wrong = await client()("POST", "/auth/login", {
        email: address,
        password: "not the password",
      });
      expect(wrong.status).toBe(401);
    }
    // The correct password does not get a free try while the bucket is full.
    const limited = await client()("POST", "/auth/login", { email: address, password });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
  });

  it("rejects a short password", async () => {
    const res = await client()("POST", "/auth/register", {
      email: email("weak"),
      password: "short",
      name: "Weak",
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe("WEAK_PASSWORD");
  });

  it("does not let a former commenter edit or delete their comment", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("comments-revoked-owner"),
      password,
      name: "Owner",
    });
    const orgId = registered.body.org.id;
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Revoked comments" });
    const boardId = board.body.board.id;

    const commenter = client();
    const commenterReg = await commenter("POST", "/auth/register", {
      email: email("comments-revoked-author"),
      password,
      name: "Commenter",
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: commenterReg.body.user.email,
    });
    await commenter("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: commenterReg.body.user.id,
      role: "commenter",
    });

    const created = await commenter("POST", `/boards/${boardId}/comments`, {
      anchor: { kind: "point", x: 1, y: 2 },
      body: "Mine",
    });
    expect(created.body.thread.comments[0].authorHandle).toBe(commenterReg.body.user.handle);
    const messageId = created.body.thread.comments[0].id;

    // The audit view filters by org_id; a comment event without it is invisible.
    const audit = await owner("GET", `/orgs/${orgId}/audit`);
    expect(audit.body.events.some((event) => event.action === "comment.created")).toBe(true);

    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: commenterReg.body.user.id,
      role: "viewer",
    });
    expect(
      (
        await commenter("PATCH", `/boards/${boardId}/comment-messages/${messageId}`, {
          body: "Changed",
        })
      ).status,
    ).toBe(403);
    expect(
      (await commenter("DELETE", `/boards/${boardId}/comment-messages/${messageId}`)).status,
    ).toBe(403);

    // A manager can delete, and the backup does not carry the deleted text.
    expect(
      (await owner("DELETE", `/boards/${boardId}/comment-messages/${messageId}`)).status,
    ).toBe(200);
    const backup = await store.commentsForBackup(boardId);
    expect(backup[0].comments[0].body).toBe("");
  });

  it("reads a stored board state without an open room", async () => {
    // `pg/rooms.mjs` used to override `pg/boards.mjs` through Object.assign, so the
    // one-argument call returned undefined and backup answered 500.
    const boardId = `backup-${Date.now()}`;
    await store.pool.query("insert into boards (id, title) values ($1, 'Backup')", [boardId]);
    const doc = new Y.Doc();
    doc.getMap("meta").set("title", "Backup");
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    await store.pool.query("insert into board_updates (board_id, update) values ($1, $2)", [
      boardId,
      Buffer.from(update),
    ]);

    const state = await store.readBoardState(boardId);
    expect(state).toBeInstanceOf(Uint8Array);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, state);
    expect(restored.getMap("meta").get("title")).toBe("Backup");
    restored.destroy();

    await store.pool.query("delete from boards where id = $1", [boardId]);
  });

  it("creates a board owned by its creator and lists it for them", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("board"),
      password,
      name: "Board Owner",
    });
    const orgId = registered.body.org.id;

    const created = await owner("POST", `/orgs/${orgId}/boards`, { title: "IAM board" });
    expect(created.status).toBe(201);
    expect(created.body.board.owner_id).toBe(registered.body.user.id);

    const list = await owner("GET", `/orgs/${orgId}/boards`);
    expect(list.body.boards.map((board) => board.id)).toContain(created.body.board.id);

    const access = await owner("GET", `/boards/${created.body.board.id}/access`);
    expect(access.body.access).toMatchObject({ allowed: true, role: "owner", pdfExportAvailable: true });
    const previousBilling = process.env.REMO_BILLING;
    process.env.REMO_BILLING = "on";
    try {
      const free = await owner("GET", `/boards/${created.body.board.id}/access`);
      expect(free.body.access).toMatchObject({ allowed: true, role: "owner", pdfExportAvailable: false });
      expect(free.body.access.capabilities).toContain("board.export");
    } finally {
      if (previousBilling === undefined) delete process.env.REMO_BILLING;
      else process.env.REMO_BILLING = previousBilling;
    }
  });

  it("keeps one emoji on a board and refuses a long icon", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("board-icon"),
      password,
      name: "Icon Owner",
    });
    const created = await owner("POST", `/orgs/${registered.body.org.id}/boards`, {
      title: "Icon board",
    });
    const boardId = created.body.board.id;

    const saved = await owner("PATCH", `/boards/${boardId}/icon`, { icon: "🚀" });
    expect(saved.status).toBe(200);
    expect(saved.body.board.icon).toBe("🚀");

    const cleared = await owner("PATCH", `/boards/${boardId}/icon`, { icon: "" });
    expect(cleared.body.board.icon).toBe("");

    const tooLong = await owner("PATCH", `/boards/${boardId}/icon`, {
      icon: "🚀".repeat(17),
    });
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.error).toBe("ICON_TOO_LONG");
  });

  it("lists the board directory by organisation, name, author and page", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("directory"),
      password,
      name: "Directory Owner",
    });
    const orgId = registered.body.org.id;
    const org = await store.getOrg(orgId);
    for (const title of ["Beta plan", "Alpha plan", "Gamma plan"]) {
      const created = await owner("POST", `/orgs/${orgId}/boards`, { title });
      expect(created.status).toBe(201);
    }

    const first = await store.listBoardDirectory(registered.body.user.id, {
      orgSlug: org.slug,
      q: "plan",
      sort: "name",
      dir: "asc",
      limit: 2,
    });
    expect(first.total).toBe(3);
    expect(first.boards.map((board) => board.title)).toEqual(["Alpha plan", "Beta plan"]);
    expect(first.boards[0]).toMatchObject({
      createdByName: "Directory Owner",
      orgId,
    });
    expect(first.boards[0].createdAt).toBeTruthy();
    expect(first.boards[0].createdByHandle).toBeTruthy();

    const second = await store.listBoardDirectory(registered.body.user.id, {
      orgSlug: org.slug,
      sort: "name",
      dir: "asc",
      page: 2,
      limit: 2,
    });
    expect(second.boards.map((board) => board.title)).toEqual(["Gamma plan"]);

    const stranger = client();
    await stranger("POST", "/auth/register", {
      email: email("directory-stranger"),
      password,
      name: "Stranger",
    });
    const hidden = await store.listBoardDirectory((await stranger("GET", "/auth/me")).body.user.id, {
      orgSlug: org.slug,
    });
    expect(hidden.total).toBe(0);
    expect(hidden.boards).toEqual([]);
  });

  it("lets a member create a board and refuses a guest", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("create-owner"),
      password,
      name: "Create Owner",
    });
    const orgId = registered.body.org.id;

    const me = await owner("GET", "/auth/me");
    expect(me.body.orgs[0].capabilities).toContain("board.create");

    const host = await owner("POST", `/orgs/${orgId}/boards`, { title: "Guest host" });
    const guestEmail = email("create-guest");
    const invite = await owner("POST", `/boards/${host.body.board.id}/invitations`, {
      email: guestEmail,
      role: "viewer",
    });
    expect(invite.status).toBe(201);

    const guest = client();
    await guest("POST", "/auth/register", {
      email: guestEmail,
      password,
      name: "Create Guest",
    });
    await guest("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    const guestMe = await guest("GET", "/auth/me");
    const guestOrg = guestMe.body.orgs.find((org) => org.id === orgId);
    expect(guestOrg.capabilities).toEqual([]);

    const denied = await guest("POST", `/orgs/${orgId}/boards`, { title: "No" });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe("BOARD_CREATE_FORBIDDEN");
  });

  it("lists the people a card can be assigned to", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("people-owner"),
      password,
      name: "People Owner",
    });
    const board = await owner("POST", `/orgs/${registered.body.org.id}/boards`, {
      title: "People board",
    });

    const list = await owner("GET", `/boards/${board.body.board.id}/people`);
    expect(list.status).toBe(200);
    expect(list.body.people).toEqual([
      { id: registered.body.user.id, name: "People Owner" },
    ]);

    const second = client();
    const secondReg = await second("POST", "/auth/register", {
      email: email("people-second"),
      password,
      name: "Second Person",
    });
    const invite = await owner("POST", `/orgs/${registered.body.org.id}/invitations`, {
      email: secondReg.body.user.email,
    });
    await second("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    await owner("POST", `/boards/${board.body.board.id}/grants`, {
      subjectType: "user",
      subjectId: secondReg.body.user.id,
      role: "editor",
    });

    const after = await owner("GET", `/boards/${board.body.board.id}/people`);
    expect(after.body.people.map((person) => person.name)).toEqual([
      "People Owner",
      "Second Person",
    ]);

    const anonymous = await client()("GET", `/boards/${board.body.board.id}/people`);
    expect(anonymous.status).toBe(401);

    // An account that only the public link lets in is a guest: it learns no names (ADR-362).
    const visitor = client();
    await visitor("POST", "/auth/register", {
      email: email("people-visitor"),
      password,
      name: "Link Visitor",
    });
    await owner("PUT", `/boards/${board.body.board.id}/link`, { enabled: true });
    const opened = await visitor("GET", `/boards/${board.body.board.id}/access`);
    expect(opened.body.access.sources).toEqual(["link"]);
    const hidden = await visitor("GET", `/boards/${board.body.board.id}/people`);
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(hidden.body)).not.toContain("Owner");
    // The invited person keeps the list while the link is on.
    expect((await second("GET", `/boards/${board.body.board.id}/people`)).body.people).toHaveLength(2);
  });

  it("lets a commenter write, a viewer read, and reopens a resolved thread", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("comments-owner"),
      password,
      name: "Comments Owner",
    });
    const orgId = registered.body.org.id;
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Comments board" });
    const boardId = board.body.board.id;

    const commenter = client();
    const commenterReg = await commenter("POST", "/auth/register", {
      email: email("comments-commenter"),
      password,
      name: "Commenter",
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: commenterReg.body.user.email,
    });
    await commenter("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: commenterReg.body.user.id,
      role: "commenter",
    });

    const created = await commenter("POST", `/boards/${boardId}/comments`, {
      anchor: { kind: "point", x: 10, y: 20 },
      body: "First thought",
    });
    expect(created.status).toBe(201);
    expect(created.body.thread.comments[0].authorName).toBe("Commenter");

    const viewer = client();
    const viewerReg = await viewer("POST", "/auth/register", {
      email: email("comments-viewer"),
      password,
      name: "Viewer",
    });
    const invite2 = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: viewerReg.body.user.email,
    });
    await viewer("POST", "/invitations/accept", {
      token: new URL(invite2.body.url).searchParams.get("invite"),
    });
    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: viewerReg.body.user.id,
      role: "viewer",
    });

    const list = await viewer("GET", `/boards/${boardId}/comments`);
    expect(list.status).toBe(200);
    expect(list.body.threads).toHaveLength(1);

    const denied = await viewer("POST", `/boards/${boardId}/comments`, {
      anchor: { kind: "point", x: 0, y: 0 },
      body: "nope",
    });
    expect(denied.status).toBe(403);

    const threadId = created.body.thread.id;
    const resolved = await commenter("PATCH", `/boards/${boardId}/comments/${threadId}`, {
      resolved: true,
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.thread.resolvedAt).toBeTruthy();

    // Reopening takes the right that resolving takes (UX-114): a viewer has neither.
    const refused = await viewer("PATCH", `/boards/${boardId}/comments/${threadId}`, { resolved: false });
    expect(refused.status).toBe(403);
    const reopened = await commenter("PATCH", `/boards/${boardId}/comments/${threadId}`, { resolved: false });
    expect(reopened.status).toBe(200);
    expect((await viewer("GET", `/boards/${boardId}/comments`)).body.threads[0].resolvedAt).toBeNull();
    await commenter("PATCH", `/boards/${boardId}/comments/${threadId}`, { resolved: true });

    // A person's own comment is never new to them; to the others it is, until they read it (UX-116).
    const unread = async (who) => (await who("GET", `/boards/${boardId}/comments`)).body.threads[0].unread;
    expect([await unread(commenter), await unread(viewer), await unread(owner)]).toEqual([0, 1, 1]);
    await viewer("POST", `/boards/${boardId}/comments/${threadId}/read`);
    expect([await unread(viewer), await unread(owner)]).toEqual([0, 1]);

    const reply = await commenter("POST", `/boards/${boardId}/comments/${threadId}/replies`, {
      body: "Reopened",
    });
    expect(reply.status).toBe(201);
    const after = await viewer("GET", `/boards/${boardId}/comments`);
    expect(after.body.threads[0].resolvedAt).toBeNull();
    expect(after.body.threads[0].comments).toHaveLength(2);

    // Restore belongs to a manager: a viewer cannot replace the discussion.
    const viewerRestore = await viewer("POST", `/boards/${boardId}/comments/restore`, {
      threads: [],
    });
    expect(viewerRestore.status).toBe(403);

    const restored = await owner("POST", `/boards/${boardId}/comments/restore`, {
      threads: [
        {
          anchor: { kind: "point", x: 5, y: 6 },
          resolvedAt: null,
          createdByName: "Restored Author",
          createdAt: "2026-10-01T10:00:00.000Z",
          comments: [
            {
              authorName: "Restored Author",
              body: "From the backup",
              createdAt: "2026-10-01T10:00:00.000Z",
            },
            {
              authorName: "Restored Author",
              body: "And a reply",
              createdAt: "2026-10-01T10:05:00.000Z",
            },
          ],
        },
      ],
    });
    expect(restored.status).toBe(200);
    expect(restored.body.restored).toBe(1);

    const afterRestore = await owner("GET", `/boards/${boardId}/comments`);
    expect(afterRestore.body.threads).toHaveLength(1);
    expect(afterRestore.body.threads[0].comments).toHaveLength(2);
    expect(afterRestore.body.threads[0].comments[1].body).toBe("And a reply");
    expect(afterRestore.body.threads[0].createdByName).toBe("Restored Author");

    const cleared = await owner("POST", `/boards/${boardId}/comments/restore`, { threads: [] });
    expect(cleared.status).toBe(200);
    const afterClear = await owner("GET", `/boards/${boardId}/comments`);
    expect(afterClear.body.threads).toHaveLength(0);

    const anonymous = await client()("GET", `/boards/${boardId}/comments`);
    expect(anonymous.status).toBe(401);
  });

  it("hides a private board from a stranger and from a signed-out visitor", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("private"),
      password,
      name: "Private",
    });
    const board = await owner("POST", `/orgs/${registered.body.org.id}/boards`, {
      title: "Private board",
    });
    const id = board.body.board.id;

    const anonymous = await client()("GET", `/boards/${id}`);
    expect(anonymous.status).toBe(401);

    const stranger = client();
    await stranger("POST", "/auth/register", {
      email: email("stranger"),
      password,
      name: "Stranger",
    });
    const denied = await stranger("GET", `/boards/${id}`);
    // 404, not 403: a stranger must not learn that the board exists.
    expect(denied.status).toBe(404);

    // The access endpoint is the other way to ask: it must not leak metadata either.
    const access = await stranger("GET", `/boards/${id}/access`);
    expect(access.status).toBe(404);
    expect(access.body).toEqual({ error: "RESOURCE_NOT_AVAILABLE", message: "not found" });
    expect(JSON.stringify(access.body)).not.toContain("Private board");
    expect(JSON.stringify(access.body)).not.toContain(registered.body.org.id);
    expect(JSON.stringify(access.body)).not.toContain("visibility");
  });

  it("shares with a user, and the grant survives a re-read", async () => {
    const owner = client();
    const ownerReg = await owner("POST", "/auth/register", {
      email: email("share-owner"),
      password,
      name: "Share Owner",
    });
    const board = await owner("POST", `/orgs/${ownerReg.body.org.id}/boards`, {
      title: "Shared board",
    });
    const boardId = board.body.board.id;

    const guest = client();
    const guestReg = await guest("POST", "/auth/register", {
      email: email("share-guest"),
      password,
      name: "Share Guest",
    });
    // A grant applies to somebody who has a seat in the board's organisation; the
    // invitation is how that seat appears (a stranger from another workspace cannot be
    // granted in, which is the point of the org gate).
    const invite = await owner("POST", `/orgs/${ownerReg.body.org.id}/invitations`, {
      email: guestReg.body.user.email,
    });
    await guest("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    const before = await guest("GET", `/boards/${boardId}`);
    expect(before.status).toBe(404);

    const granted = await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: guestReg.body.user.id,
      role: "viewer",
    });
    expect(granted.status).toBe(200);

    const after = await guest("GET", `/boards/${boardId}/access`);
    expect(after.body.access).toMatchObject({ allowed: true, role: "viewer" });
    expect(after.body.access.sources).toContain("grant:user");

    // The sharing dialog shows people, so the grant carries their name and address.
    const listed = await owner("GET", `/boards/${boardId}/grants`);
    expect(listed.body.grants[0]).toMatchObject({
      subject_name: "Share Guest",
      subject_email: email("share-guest"),
    });

    // A viewer cannot share: the capability check is on the route, not in the UI.
    const cannotShare = await guest("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: guestReg.body.user.id,
      role: "editor",
    });
    expect(cannotShare.status).toBe(403);

    const revoked = await owner("DELETE", `/boards/${boardId}/grants/user/${guestReg.body.user.id}`);
    expect(revoked.status).toBe(200);
    const gone = await guest("GET", `/boards/${boardId}/access`);
    // Revoked means the board is no longer visible at all, metadata included.
    expect(gone.status).toBe(404);
    expect(gone.body.board).toBeUndefined();
  });

  it("claims an unclaimed room once, and only while signed in", async () => {
    const room = `claim-${stamp}`;
    await store.createIamBoard({ id: room, orgId: null, teamId: null, ownerId: null, title: "Old room" });

    const anonymous = await client()("POST", `/boards/${room}/claim`, {});
    expect(anonymous.status).toBe(401);

    const first = client();
    await first("POST", "/auth/register", { email: email("claim-1"), password, name: "First" });
    const claimed = await first("POST", `/boards/${room}/claim`, {});
    expect(claimed.status).toBe(200);
    expect(claimed.body.board.owner_id).toBeTruthy();

    const second = client();
    await second("POST", "/auth/register", { email: email("claim-2"), password, name: "Second" });
    const again = await second("POST", `/boards/${room}/claim`, {});
    expect(again.status).toBe(409);
  });

  it("closes an unclaimed room until it is claimed", async () => {
    const room = `legacy-${stamp}`;
    await store.createIamBoard({ id: room, orgId: null, teamId: null, ownerId: null, title: "Legacy" });
    // The access route still describes the state, so the client can offer a claim...
    const res = await client()("GET", `/boards/${room}/access`);
    expect(res.status).toBe(200);
    expect(res.body.access).toMatchObject({
      allowed: false,
      reason: "UNCLAIMED",
      capabilities: [],
    });
    // ...but the projection is closed, not a second door around the socket (ADR-174).
    const projection = await client()("GET", `/boards/${room}`);
    expect(projection.status).toBe(403);
  });

  it("treats a malformed session cookie as anonymous instead of crashing", async () => {
    const broken = await fetch(`${base}/auth/me`, {
      headers: { Cookie: "remo_session=%E0%A4%A" },
    });
    expect(broken.status).toBe(401);

    // The service is still answering: one bad cookie did not take it down.
    const next = await fetch(`${base}/auth/me`);
    expect(next.status).toBe(401);
  });

  it("refuses an editor who promotes anyone, including themselves, to co-owner", async () => {
    const owner = client();
    const ownerReg = await owner("POST", "/auth/register", {
      email: email("coowner-owner"),
      password,
      name: "Owner",
    });
    const orgId = ownerReg.body.org.id;
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Managed" });
    const boardId = board.body.board.id;

    const editor = client();
    const editorReg = await editor("POST", "/auth/register", {
      email: email("coowner-editor"),
      password,
      name: "Editor",
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: editorReg.body.user.email,
    });
    await editor("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: editorReg.body.user.id,
      role: "editor",
    });

    // Self-promotion is the reported hole: sharing must not become management.
    const self = await editor("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: editorReg.body.user.id,
      role: "coowner",
    });
    expect(self.status).toBe(403);

    const third = client();
    const thirdReg = await third("POST", "/auth/register", {
      email: email("coowner-third"),
      password,
      name: "Third",
    });
    const invite2 = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: thirdReg.body.user.email,
    });
    await third("POST", "/invitations/accept", {
      token: new URL(invite2.body.url).searchParams.get("invite"),
    });

    // Promoting somebody else to co-owner is equally a management decision.
    const promote = await editor("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: thirdReg.body.user.id,
      role: "coowner",
    });
    expect(promote.status).toBe(403);

    // The owner may; once the third person is a co-owner, an editor may not demote them.
    expect(
      (
        await owner("POST", `/boards/${boardId}/grants`, {
          subjectType: "user",
          subjectId: thirdReg.body.user.id,
          role: "coowner",
        })
      ).status,
    ).toBe(200);
    const demote = await editor("DELETE", `/boards/${boardId}/grants/user/${thirdReg.body.user.id}`);
    expect(demote.status).toBe(403);
    const grants = await owner("GET", `/boards/${boardId}/grants`);
    expect(
      grants.body.grants.find((grant) => grant.subject_id === thirdReg.body.user.id)?.role,
    ).toBe("coowner");
  });
});

suite("invitations and administration", () => {
  /** Owner of a fresh organisation plus the ids the tests need. */
  async function setup(tag) {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email(tag),
      password,
      name: tag,
    });
    return { owner, orgId: registered.body.org.id, userId: registered.body.user.id, email: email(tag) };
  }

  it("invites by email, and the invited account accepts into the organisation", async () => {
    const { owner, orgId } = await setup("inv-owner");
    const guestEmail = email("inv-guest");

    const created = await owner("POST", `/orgs/${orgId}/invitations`, { email: guestEmail });
    expect(created.status).toBe(201);
    expect(created.body.url).toContain("invite=");
    expect(JSON.stringify(created.body)).not.toContain("token=");

    const pending = await owner("GET", `/orgs/${orgId}/invitations`);
    expect(pending.body.invitations.map((invite) => invite.email)).toContain(guestEmail);

    const invited = client();
    await invited("POST", "/auth/register", { email: guestEmail, password, name: "Guest" });
    const token = new URL(created.body.url).searchParams.get("invite");
    const accepted = await invited("POST", "/invitations/accept", { token });
    expect(accepted.status).toBe(200);

    const me = await invited("GET", "/auth/me");
    expect(me.body.orgs.map((org) => org.id)).toContain(orgId);

    // The same token cannot be used twice.
    const again = await invited("POST", "/invitations/accept", { token });
    expect(again.status).toBe(410);
  });

  it("gives every account a unique handle and rejects invalid ones", async () => {
    const first = client();
    const a = await first("POST", "/auth/register", {
      email: email("handle-a"),
      password,
      name: "A",
    });
    expect(a.body.user.handle).toMatch(/^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/);

    const second = client();
    const b = await second("POST", "/auth/register", {
      email: email("handle-b"),
      password,
      name: "B",
      handle: "unique.nick-1",
    });
    expect(b.body.user.handle).toBe("unique.nick-1");

    const duplicate = await client()("POST", "/auth/register", {
      email: email("handle-c"),
      password,
      name: "C",
      handle: "unique.nick-1",
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe("HANDLE_TAKEN");

    for (const handle of ["ab", "has space", "bad(handle)", "admin"]) {
      const res = await client()("POST", "/auth/register", {
        email: email(`handle-bad-${handle.replace(/[^a-z]/g, "")}`),
        password,
        name: "Bad",
        handle,
      });
      expect(res.status, handle).toBe(422);
    }

    // A handle is stored lower-case; the same person may change it.
    const renamed = await first("PATCH", "/auth/me", { handle: "Renamed.Handle" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.user.handle).toBe("renamed.handle");
  });

  it("renames the account and keeps the session name current", async () => {
    const api = client();
    const registered = await api("POST", "/auth/register", {
      email: email("rename-account"),
      password,
      name: "Before",
    });
    expect(registered.body.user.name).toBe("Before");

    const changed = await api("PATCH", "/auth/me", { name: "After" });
    expect(changed.status).toBe(200);
    expect(changed.body.user.name).toBe("After");
    expect((await api("GET", "/auth/me")).body.user.name).toBe("After");

    expect((await api("PATCH", "/auth/me", { name: "   " })).status).toBe(422);
  });

  it("renames an organisation and edits a team, but not one still in use", async () => {
    const { owner, orgId } = await setup("team-edit");
    const created = await owner("POST", `/orgs/${orgId}/teams`, { name: "Design" });
    expect(created.status).toBe(201);
    const teamId = created.body.team.id;

    const renamedOrg = await owner("PATCH", `/orgs/${orgId}`, { name: "Studio" });
    expect(renamedOrg.status).toBe(200);
    expect(renamedOrg.body.org.name).toBe("Studio");
    const renamedTeam = await owner("PATCH", `/orgs/${orgId}/teams/${teamId}`, {
      name: "Product",
    });
    expect(renamedTeam.status).toBe(200);
    expect(renamedTeam.body.team.name).toBe("Product");

    const memberEmail = email("team-member");
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, { email: memberEmail });
    const member = client();
    const memberReg = await member("POST", "/auth/register", {
      email: memberEmail,
      password,
      name: "Member",
    });
    await member("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    expect((await member("PATCH", `/orgs/${orgId}`, { name: "Nope" })).status).toBe(403);
    expect(
      (await member("PATCH", `/orgs/${orgId}/teams/${teamId}`, { name: "Nope" })).status,
    ).toBe(403);

    expect(
      (
        await owner("POST", `/orgs/${orgId}/teams/${teamId}/members`, {
          userId: memberReg.body.user.id,
          role: "member",
        })
      ).status,
    ).toBe(200);
    expect((await owner("GET", `/orgs/${orgId}/teams/${teamId}/members`)).body.members).toHaveLength(1);
    expect(
      (
        await owner(
          "DELETE",
          `/orgs/${orgId}/teams/${teamId}/members/${memberReg.body.user.id}`,
        )
      ).status,
    ).toBe(200);

    const board = await owner("POST", `/orgs/${orgId}/boards`, {
      title: "Team board",
      teamId,
    });
    expect(board.status).toBe(201);
    const inUse = await owner("DELETE", `/orgs/${orgId}/teams/${teamId}`);
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toBe("TEAM_IN_USE");

    const spare = await owner("POST", `/orgs/${orgId}/teams`, { name: "Spare" });
    expect((await owner("DELETE", `/orgs/${orgId}/teams/${spare.body.team.id}`)).status).toBe(200);
  });

  it("refuses an invitation opened by the wrong account without consuming it", async () => {
    const { owner, orgId } = await setup("inv-wrong");
    const targetEmail = email("inv-target");
    const created = await owner("POST", `/orgs/${orgId}/invitations`, { email: targetEmail });
    const token = new URL(created.body.url).searchParams.get("invite");

    const stranger = client();
    await stranger("POST", "/auth/register", { email: email("inv-stranger"), password, name: "S" });
    const refused = await stranger("POST", "/invitations/accept", { token });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe("EMAIL_MISMATCH");

    // No membership leaked and the invitation is still pending for its recipient.
    expect((await stranger("GET", `/orgs/${orgId}/boards`)).status).toBe(404);
    const pending = await owner("GET", `/orgs/${orgId}/invitations`);
    expect(pending.body.invitations.map((invite) => invite.email)).toContain(targetEmail);

    // The intended account can still use the same token.
    const target = client();
    await target("POST", "/auth/register", { email: targetEmail, password, name: "Target" });
    expect((await target("POST", "/invitations/accept", { token })).status).toBe(200);
  });

  it("invites a guest to one board and gives them only that board", async () => {
    const { owner, orgId, userId } = await setup("guest-owner");
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Guest board" });
    const other = await owner("POST", `/orgs/${orgId}/boards`, { title: "Other board" });
    const boardId = board.body.board.id;

    const guestEmail = email("guest-person");
    const created = await owner("POST", `/boards/${boardId}/invitations`, {
      email: guestEmail,
      role: "viewer",
    });
    expect(created.status).toBe(201);

    const guest = client();
    await guest("POST", "/auth/register", { email: guestEmail, password, name: "Guest" });
    const token = new URL(created.body.url).searchParams.get("invite");
    expect((await guest("POST", "/invitations/accept", { token })).status).toBe(200);

    expect((await guest("GET", `/boards/${boardId}/access`)).body.access.allowed).toBe(true);
    // A guest does not see the rest of the organisation, and has no team access.
    expect((await guest("GET", `/boards/${other.body.board.id}`)).status).toBe(404);
    expect((await guest("GET", `/orgs/${orgId}/boards`)).status).toBe(404);
    expect(userId).toBeTruthy();
  });

  it("suspends a member: their boards stop answering and their session survives", async () => {
    const { owner, orgId } = await setup("susp-owner");
    const member = client();
    const memberReg = await member("POST", "/auth/register", {
      email: email("susp-member"),
      password,
      name: "Member",
    });
    const invitation = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: memberReg.body.user.email,
    });
    // The account exists but is not in the org yet: add through an invitation.
    expect(invitation.status).toBe(201);

    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Shared" });

    // The account is not a member yet, so a grant does nothing; accepting the invitation
    // gives it a seat, and only then does the grant apply.
    expect((await member("GET", `/boards/${board.body.board.id}`)).status).toBe(404);
    const token = new URL(invitation.body.url).searchParams.get("invite");
    await member("POST", "/invitations/accept", { token });
    await owner("POST", `/boards/${board.body.board.id}/grants`, {
      subjectType: "user",
      subjectId: memberReg.body.user.id,
      role: "editor",
    });
    expect((await member("GET", `/boards/${board.body.board.id}`)).status).toBe(200);

    const suspended = await owner("POST", `/orgs/${orgId}/members/${memberReg.body.user.id}/suspend`);
    expect(suspended.status).toBe(200);
    // A session is not owned by one organisation; the board decision closes this one.
    expect((await member("GET", "/auth/me")).status).toBe(200);
    expect((await member("GET", `/boards/${board.body.board.id}`)).status).toBe(404);
  });

  it("refuses to remove a member who still owns boards", async () => {
    const { owner, orgId, userId } = await setup("own-owner");
    await owner("POST", `/orgs/${orgId}/boards`, { title: "Belongs to owner" });

    const refused = await owner("DELETE", `/orgs/${orgId}/members/${userId}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("OWNER_TRANSFER_REQUIRED");
    expect(refused.body.boards).toHaveLength(1);
  });

  it("transfers ownership to another member and keeps the old owner as editor", async () => {
    const { owner, orgId, userId } = await setup("transfer-owner");
    const other = client();
    const otherReg = await other("POST", "/auth/register", {
      email: email("transfer-target"),
      password,
      name: "New owner",
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: otherReg.body.user.email,
    });
    const token = new URL(invite.body.url).searchParams.get("invite");
    await other("POST", "/invitations/accept", { token });

    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Handover" });
    const boardId = board.body.board.id;
    const transferred = await owner("POST", `/boards/${boardId}/transfer`, {
      userId: otherReg.body.user.id,
    });
    expect(transferred.status).toBe(200);

    const ownerAccess = await owner("GET", `/boards/${boardId}/access`);
    expect(ownerAccess.body.access.role).toBe("editor");
    const newAccess = await other("GET", `/boards/${boardId}/access`);
    expect(newAccess.body.access.role).toBe("owner");
    expect(userId).toBeTruthy();
  });

  it("refuses to remove the last organisation admin", async () => {
    const { owner, orgId, userId } = await setup("last-admin");
    const refused = await owner("DELETE", `/orgs/${orgId}/admin-roles/${userId}/org_admin`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("LAST_ADMIN");
  });

  it("shows the audit to an administrator", async () => {
    const { owner, orgId } = await setup("audit-owner");
    const res = await owner("GET", `/orgs/${orgId}/audit`);
    expect(res.status).toBe(200);
    expect(res.body.events.length).toBeGreaterThan(0);
  });
});

suite("organisation screens", () => {
  async function setup(tag) {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email(tag),
      password,
      name: tag,
    });
    return { owner, orgId: registered.body.org.id, userId: registered.body.user.id };
  }

  async function addMember(owner, orgId, tag) {
    const person = client();
    const registered = await person("POST", "/auth/register", {
      email: email(tag),
      password,
      name: tag,
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: registered.body.user.email,
    });
    await person("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    return { person, id: registered.body.user.id, email: registered.body.user.email };
  }

  it("tells the caller their own organisation roles", async () => {
    const { owner, orgId } = await setup("roles-owner");
    const org = await owner("GET", `/orgs/${orgId}`);
    expect(org.status).toBe(200);
    expect(org.body.roles).toEqual(["org_admin"]);
  });

  it("lists members with their administrator roles", async () => {
    const { owner, orgId, userId } = await setup("members-owner");
    const member = await addMember(owner, orgId, "members-person");
    expect((await owner("PUT", `/orgs/${orgId}/admin-roles/${member.id}/user_admin`)).status).toBe(
      200,
    );

    const list = await member.person("GET", `/orgs/${orgId}/members`);
    expect(list.status).toBe(200);
    const ownerRow = list.body.members.find((row) => row.id === userId);
    expect(ownerRow.roles).toEqual(["org_admin"]);
    expect(ownerRow.relation).toBe("member");
    const personRow = list.body.members.find((row) => row.id === member.id);
    expect(personRow.roles).toEqual(["user_admin"]);
  });

  it("hides guests from an ordinary member but shows them to an administrator", async () => {
    const { owner, orgId } = await setup("guestlist-owner");
    const member = await addMember(owner, orgId, "guestlist-member");
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Guest list" });
    const guestEmail = email("guestlist-guest");
    const invite = await owner("POST", `/boards/${board.body.board.id}/invitations`, {
      email: guestEmail,
      role: "viewer",
    });
    const guest = client();
    await guest("POST", "/auth/register", { email: guestEmail, password, name: "Guest" });
    await guest("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    const asMember = await member.person("GET", `/orgs/${orgId}/members`);
    expect(asMember.body.members.every((row) => row.relation === "member")).toBe(true);
    expect(JSON.stringify(asMember.body)).not.toContain(guestEmail);

    const asAdmin = await owner("GET", `/orgs/${orgId}/members`);
    expect(asAdmin.body.members.some((row) => row.email === guestEmail)).toBe(true);
  });

  it("restores a suspended member", async () => {
    const { owner, orgId } = await setup("restore-owner");
    const person = await addMember(owner, orgId, "restore-person");

    expect((await owner("POST", `/orgs/${orgId}/members/${person.id}/suspend`)).status).toBe(200);
    expect((await owner("POST", `/orgs/${orgId}/members/${person.id}/restore`)).status).toBe(200);
    const list = await owner("GET", `/orgs/${orgId}/members`);
    expect(list.body.members.find((row) => row.id === person.id).state).toBe("active");
  });

  it("ends the rights of a suspended admin, who cannot restore themselves", async () => {
    const { owner, orgId } = await setup("sa-owner");
    const admin = await addMember(owner, orgId, "sa-admin");
    await owner("PUT", `/orgs/${orgId}/admin-roles/${admin.id}/org_admin`);

    expect((await owner("POST", `/orgs/${orgId}/members/${admin.id}/suspend`)).status).toBe(200);

    expect((await admin.person("POST", `/orgs/${orgId}/members/${admin.id}/restore`)).status).toBe(403);
    expect((await admin.person("GET", `/orgs/${orgId}/audit`)).status).toBe(403);
    expect((await admin.person("PUT", `/orgs/${orgId}/admin-roles/${admin.id}/org_admin`)).status).toBe(403);
    const list = await owner("GET", `/orgs/${orgId}/members`);
    expect(list.body.members.find((row) => row.id === admin.id).state).toBe("suspended");
  });

  it("removes a removed admin's roles, so returning does not bring them back", async () => {
    const { owner, orgId } = await setup("ra-owner");
    const admin = await addMember(owner, orgId, "ra-admin");
    await owner("PUT", `/orgs/${orgId}/admin-roles/${admin.id}/org_admin`);

    expect((await owner("DELETE", `/orgs/${orgId}/members/${admin.id}`)).status).toBe(200);
    expect((await admin.person("GET", `/orgs/${orgId}/audit`)).status).toBe(403);

    const invite = await owner("POST", `/orgs/${orgId}/invitations`, { email: admin.email });
    await admin.person("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    expect((await admin.person("GET", `/orgs/${orgId}/audit`)).status).toBe(403);
  });

  it("does not remove the last admin", async () => {
    const { owner, orgId, userId } = await setup("la-owner");
    const refused = await owner("DELETE", `/orgs/${orgId}/members/${userId}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("LAST_ADMIN");
  });

  it("does not let an admin act on an account outside the organisation", async () => {
    const { owner: attacker, orgId } = await setup("st-attacker");
    const { owner: victim, userId: victimId } = await setup("st-victim");

    expect((await attacker("POST", `/orgs/${orgId}/members/${victimId}/suspend`)).status).toBe(404);
    expect((await attacker("DELETE", `/orgs/${orgId}/members/${victimId}`)).status).toBe(404);
    const role = await attacker("PUT", `/orgs/${orgId}/admin-roles/${victimId}/user_admin`);
    expect(role.status).toBe(422);
    expect(role.body.error).toBe("TARGET_NOT_MEMBER");

    expect((await victim("GET", "/auth/me")).status).toBe(200);
    const members = await attacker("GET", `/orgs/${orgId}/members`);
    expect(members.body.members.map((row) => row.id)).not.toContain(victimId);
  });

  it("does not let an invitation lift a suspension", async () => {
    const { owner, orgId } = await setup("si-owner");
    const person = await addMember(owner, orgId, "si-person");
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Invited" });
    await owner("POST", `/orgs/${orgId}/members/${person.id}/suspend`);

    const invite = await owner("POST", `/boards/${board.body.board.id}/invitations`, {
      email: person.email,
      role: "editor",
    });
    expect(invite.status).toBe(201);
    const accepted = await person.person("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    expect(accepted.status).toBe(403);
    expect(accepted.body.error).toBe("ORG_SUSPENDED");
    const list = await owner("GET", `/orgs/${orgId}/members`);
    expect(list.body.members.find((row) => row.id === person.id).state).toBe("suspended");
    expect((await person.person("GET", `/boards/${board.body.board.id}`)).status).toBe(404);
  });

  /** A board, its owner, a member editor and a guest editor. */
  async function boardWithEditors(tag) {
    const { owner, orgId } = await setup(`${tag}-owner`);
    const editor = await addMember(owner, orgId, `${tag}-editor`);
    const created = await owner("POST", `/orgs/${orgId}/boards`, { title: tag });
    const boardId = created.body.board.id;
    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: editor.id,
      role: "editor",
    });
    const guest = client();
    const guestEmail = email(`${tag}-guest`);
    const registered = await guest("POST", "/auth/register", {
      email: guestEmail,
      password,
      name: "Guest",
    });
    const invite = await owner("POST", `/boards/${boardId}/invitations`, {
      email: guestEmail,
      role: "editor",
    });
    await guest("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    return { owner, orgId, boardId, editor: editor.person, guest, guestId: registered.body.user.id };
  }

  it("keeps a guest editor out of sharing, but not out of the board", async () => {
    const { owner, boardId, guest, guestId } = await boardWithEditors("ge");

    const access = await guest("GET", `/boards/${boardId}/access`);
    expect(access.body.access.capabilities).toContain("board.edit");
    expect(access.body.access.capabilities).not.toContain("board.share");
    expect((await guest("GET", `/boards/${boardId}/grants`)).status).toBe(403);
    expect(
      (await guest("POST", `/boards/${boardId}/invitations`, { email: email("ge-friend"), role: "editor" })).status,
    ).toBe(403);

    const promoted = await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: guestId,
      role: "coowner",
    });
    expect(promoted.status).toBe(422);
  });

  it("does not give a guest management through a co-owner grant made earlier", async () => {
    const { boardId, guest, guestId } = await boardWithEditors("gc");
    await store.putGrant({ boardId, subjectType: "user", subjectId: guestId, role: "coowner", grantedBy: guestId });

    const access = await guest("GET", `/boards/${boardId}/access`);
    expect(access.body.access.capabilities).not.toContain("board.manage");
    expect(access.body.access.capabilities).not.toContain("board.share");
  });

  it("reserves a whole organisation's access for a manager", async () => {
    const { owner, orgId, boardId, editor } = await boardWithEditors("og");
    const grant = { subjectType: "org", subjectId: orgId, role: "editor" };

    expect((await editor("POST", `/boards/${boardId}/grants`, grant)).status).toBe(403);
    expect((await owner("POST", `/boards/${boardId}/grants`, grant)).status).toBe(200);
    expect((await editor("DELETE", `/boards/${boardId}/grants/org/${orgId}`)).status).toBe(403);
  });

  it("names a copy as the client asks, within the limits of a room name (ADR-375)", async () => {
    const { owner, boardId, editor } = await boardWithEditors("ct");
    const copy = (who, body) => who("POST", `/boards/${boardId}/duplicate`, body);

    const named = await copy(owner, { title: "  План (копия) " });
    expect(named.status).toBe(200);
    expect(named.body.board.title).toBe("План (копия)");
    expect((await copy(owner, {})).body.board.title).toMatch(/ \(copy\)$/);
    for (const title of ["", "   ", null, "я".repeat(121)]) {
      expect((await copy(owner, { title })).status, String(title)).toBe(422);
    }
    expect((await copy(editor, { title: "Чужая копия" })).status).toBe(403);
  });

  it("reserves copying a board and replacing its discussion for a manager", async () => {
    const { owner, boardId, editor, guest } = await boardWithEditors("cp");

    expect((await editor("POST", `/boards/${boardId}/duplicate`)).status).toBe(403);
    expect((await guest("POST", `/boards/${boardId}/duplicate`)).status).toBe(403);
    expect((await owner("POST", `/boards/${boardId}/duplicate`)).status).toBe(200);

    expect((await editor("POST", `/boards/${boardId}/comments/restore`, { threads: [] })).status).toBe(403);
    expect((await owner("POST", `/boards/${boardId}/comments/restore`, { threads: [] })).status).toBe(200);
  });

  it("opens a password link with the right password and limits parallel guesses", async () => {
    const { owner, orgId } = await setup("pw-owner");
    const created = await owner("POST", `/orgs/${orgId}/boards`, { title: "Protected" });
    const boardId = created.body.board.id;
    const enabled = await owner("PUT", `/boards/${boardId}/link`, {
      enabled: true,
      password: "open sesame",
    });
    expect(enabled.status).toBe(200);
    const unlock = (body, headers = {}) =>
      fetch(`${base}/boards/${boardId}/link/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "", ...headers },
        body: JSON.stringify(body),
      });

    expect((await unlock({ password: "wrong" })).status).toBe(403);

    const opened = await unlock({ password: "open sesame" });
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get("set-cookie").split(";")[0];
    const access = await fetch(`${base}/boards/${boardId}/access`, { headers: { Cookie: cookie } });
    expect((await access.json()).access.allowed).toBe(true);

    // Thirty at once must not all reach scrypt on the same count.
    const statuses = (await Promise.all(Array.from({ length: 30 }, () => unlock({ password: "wrong" })))).map(
      (response) => response.status,
    );
    expect(statuses.filter((status) => status === 403)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(20);
  });

  it("keeps a guest out of ownership", async () => {
    const { owner, orgId } = await setup("guestown-owner");
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Guest ownership" });
    const guestEmail = email("guestown-guest");
    const invite = await owner("POST", `/boards/${board.body.board.id}/invitations`, {
      email: guestEmail,
      role: "editor",
    });
    const guest = client();
    const registered = await guest("POST", "/auth/register", {
      email: guestEmail,
      password,
      name: "Guest owner",
    });
    await guest("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    const refused = await owner("POST", `/boards/${board.body.board.id}/transfer`, {
      userId: registered.body.user.id,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe("TARGET_NOT_MEMBER");
  });

  it("shows the audit with actor and board names", async () => {
    const { owner, orgId, userId } = await setup("auditnames-owner");
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Named board" });
    expect(board.status).toBe(201);

    const events = await owner("GET", `/orgs/${orgId}/audit`);
    expect(events.status).toBe(200);
    const created = events.body.events.find((event) => event.action === "board.create");
    expect(created.actor_name).toBe("auditnames-owner");
    expect(created.board_title).toBe("Named board");
    expect(created.actor_id).toBe(userId);
  });
});

suite("organisation roles are independent", () => {
  it("lets a member read the directory but not change it, and a people-admin not hand out roles", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("independent-owner"),
      password,
      name: "Independent",
    });
    const orgId = registered.body.org.id;

    async function member(tag) {
      const person = client();
      const account = await person("POST", "/auth/register", {
        email: email(tag),
        password,
        name: tag,
      });
      const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
        email: account.body.user.email,
      });
      await person("POST", "/invitations/accept", {
        token: new URL(invite.body.url).searchParams.get("invite"),
      });
      return { person, id: account.body.user.id };
    }

    const plain = await member("independent-plain");
    expect((await plain.person("GET", `/orgs/${orgId}/members`)).status).toBe(200);
    expect(
      (
        await plain.person("POST", `/orgs/${orgId}/invitations`, {
          email: email("independent-nope"),
        })
      ).status,
    ).toBe(403);
    expect((await plain.person("GET", `/orgs/${orgId}/audit`)).status).toBe(403);

    const peopleAdmin = await member("independent-people");
    expect(
      (await owner("PUT", `/orgs/${orgId}/admin-roles/${peopleAdmin.id}/user_admin`)).status,
    ).toBe(200);
    expect(
      (
        await peopleAdmin.person("POST", `/orgs/${orgId}/invitations`, {
          email: email("independent-invitee"),
        })
      ).status,
    ).toBe(201);
    // `user_admin` manages people; handing out administrator roles stays with `org_admin`.
    expect(
      (
        await peopleAdmin.person(
          "PUT",
          `/orgs/${orgId}/admin-roles/${peopleAdmin.id}/security_admin`,
        )
      ).status,
    ).toBe(403);
    // …and so does the journal (IAM-38: org_admin or security_admin).
    expect((await peopleAdmin.person("GET", `/orgs/${orgId}/audit`)).status).toBe(403);
  });
});

suite("board discovery", () => {
  it("lists only boards the person may open, and follows the seat", async () => {
    const owner = client();
    const ownerReg = await owner("POST", "/auth/register", {
      email: email("discover-owner"),
      password,
      name: "Discover Owner",
    });
    const orgId = ownerReg.body.org.id;
    const board = await owner("POST", `/orgs/${orgId}/boards`, { title: "Discoverable" });
    const boardId = board.body.board.id;
    const other = await owner("POST", `/orgs/${orgId}/boards`, { title: "Not shared" });

    const member = client();
    const memberReg = await member("POST", "/auth/register", {
      email: email("discover-member"),
      password,
      name: "Discover Member",
    });
    const memberId = memberReg.body.user.id;
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: memberReg.body.user.email,
    });
    await member("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });

    // A seat alone is not access: the board has no grant, so it is not discoverable.
    let mine = await store.listReadableBoards(memberId);
    expect(mine.map((row) => row.id)).not.toContain(boardId);

    await owner("POST", `/boards/${boardId}/grants`, {
      subjectType: "user",
      subjectId: memberId,
      role: "viewer",
    });
    mine = await store.listReadableBoards(memberId);
    expect(mine.map((row) => row.id)).toContain(boardId);
    expect(mine.map((row) => row.id)).not.toContain(other.body.board.id);

    // Suspension is deny-overrides everywhere, including the directory.
    await owner("POST", `/orgs/${orgId}/members/${memberId}/suspend`);
    mine = await store.listReadableBoards(memberId);
    expect(mine).toHaveLength(0);
  });

  it("hides a claimed board and a closed legacy room from discovery", async () => {
    const owner = client();
    const ownerReg = await owner("POST", "/auth/register", {
      email: email("discover-legacy"),
      password,
      name: "Legacy",
    });
    const orgId = ownerReg.body.org.id;
    const claimed = await owner("POST", `/orgs/${orgId}/boards`, { title: "Claimed" });
    const claimedId = claimed.body.board.id;

    // No session, but the address names the claimed board: still not discoverable.
    expect(await discoverableBoards(store, { room: claimedId })).toEqual([]);
    // The owner reaches it through the ordinary rule.
    const owned = await store.listReadableBoards(ownerReg.body.user.id);
    expect(owned.map((row) => row.id)).toContain(claimedId);

    // A room with no owner is closed (ADR-174): not visible even when the address
    // names it. Discovery must not offer a door that answers 403.
    const room = `test-legacy-${Date.now()}`;
    await store.pool.query("insert into boards (id, title) values ($1, $2)", [room, "Old room"]);
    try {
      expect(await discoverableBoards(store, {})).toEqual([]);
      expect(await discoverableBoards(store, { room })).toEqual([]);
      expect(await store.listReadableBoards(ownerReg.body.user.id).then((rows) => rows.map((row) => row.id))).not.toContain(room);
    } finally {
      await store.pool.query("delete from boards where id = $1", [room]);
    }
  });
});

suite("plan limits", () => {
  it("refuses an invitation acceptance when the Free seats are full", async () => {
    const owner = client();
    const ownerReg = await owner("POST", "/auth/register", {
      email: email("seats-owner"),
      password,
      name: "Seats Owner",
    });
    const created = await owner("POST", "/orgs", { name: `Seats ${stamp}` });
    const orgId = created.body.org.id;

    // Four accepted invitations put the shared organisation on its Free ceiling of five.
    for (const tag of ["a", "b", "c", "d"]) {
      const person = client();
      const registered = await person("POST", "/auth/register", {
        email: email(`seats-${tag}`),
        password,
        name: `Seats ${tag}`,
      });
      const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
        email: registered.body.user.email,
      });
      expect(invite.status).toBe(201);
      const accepted = await person("POST", "/invitations/accept", {
        token: new URL(invite.body.url).searchParams.get("invite"),
      });
      expect(accepted.status).toBe(200);
    }

    // The sixth person is invited while billing is off; switching it on makes the
    // acceptance, not the invitation, the moment the seat is taken (§2.4).
    const sixth = client();
    const sixthReg = await sixth("POST", "/auth/register", {
      email: email("seats-sixth"),
      password,
      name: "Seats Sixth",
    });
    const last = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: sixthReg.body.user.email,
    });
    expect(last.status).toBe(201);
    const token = new URL(last.body.url).searchParams.get("invite");

    process.env.REMO_BILLING = "on";
    let refused;
    try {
      refused = await sixth("POST", "/invitations/accept", { token });
    } finally {
      delete process.env.REMO_BILLING;
    }
    expect(refused.status).toBe(402);
    expect(refused.body).toEqual({
      error: "PLAN_LIMIT",
      limit: "seats",
      current: 5,
      max: 5,
      plan: "free",
      message: "the free plan allows 5 seats",
    });

    // The transaction rolled back: no membership, and the invitation is still pending.
    const members = await owner("GET", `/orgs/${orgId}/members`);
    expect(members.body.members.map((member) => member.email)).not.toContain(
      sixthReg.body.user.email,
    );
    const pending = await owner("GET", `/orgs/${orgId}/invitations`);
    expect(pending.body.invitations.map((invite) => invite.email)).toContain(
      sixthReg.body.user.email,
    );

    // With billing off the same invitation still works, so the refusal was the plan.
    expect((await sixth("POST", "/invitations/accept", { token })).status).toBe(200);
    const after = await owner("GET", `/orgs/${orgId}/members`);
    expect(after.body.members.map((member) => member.email)).toContain(
      sixthReg.body.user.email,
    );
  });

  it("gives every room an ASCII address and opens it through the public entry", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("address-owner"),
      password,
      name: "Address Owner",
    });
    const orgId = registered.body.org.id;
    const created = await owner("POST", `/orgs/${orgId}/boards`, {
      title: "Карта фичей Remuka",
    });
    expect(created.status).toBe(201);
    const board = created.body.board;
    expect(board.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(board.slug).toContain("karta-fichey-remuka");

    // A private room gives an anonymous visitor no id and no title.
    const anonymous = client();
    expect((await anonymous("GET", `/rooms/${board.slug}`)).status).toBe(401);

    const resolved = await owner("GET", `/rooms/${board.slug}`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.room).toMatchObject({ id: board.id, slug: board.slug });

    // Renaming the room never moves the address. The title reaches the read model by
    // the document's save path, which this HTTP-only harness does not run, so the
    // projection is updated as that save would update it.
    await store.pool.query("update boards set title = $2 where id = $1", [
      board.id,
      "Renamed room",
    ]);
    const renamed = await owner("GET", `/rooms/${board.slug}`);
    expect(renamed.status).toBe(200);
    expect(renamed.body.room.title).toBe("Renamed room");
    expect(await store.getBoardAddress(board.id)).toBe(board.slug);

    // The directory carries the same address, so the home can link by it.
    const me = await owner("GET", "/auth/me");
    const directory = await store.listBoardDirectory(registered.body.user.id, {
      orgSlug: me.body.orgs[0].slug,
    });
    expect(directory.boards.find((row) => row.id === board.id).slug).toBe(board.slug);

    // Changing the address is exact: the old name is retired, not reused.
    const changed = await owner("PUT", `/boards/${board.id}/address`, { slug: "product-map" });
    expect(changed.status).toBe(200);
    expect(changed.body.address).toEqual({ slug: "product-map", url: "/r/product-map" });
    expect((await owner("GET", `/rooms/${board.slug}`)).status).toBe(404);
    expect((await owner("GET", "/rooms/product-map")).status).toBe(200);

    // A repeated save of the same address is a no-op, not a second audit row.
    expect(
      (await owner("PUT", `/boards/${board.id}/address`, { slug: "product-map" })).status,
    ).toBe(200);

    const { rows: audit } = await store.pool.query(
      "select action, before, after from audit_events where board_id = $1 and action = 'board.addressChanged'",
      [board.id],
    );
    expect(audit).toEqual([
      {
        action: "board.addressChanged",
        before: { slug: board.slug },
        after: { slug: "product-map" },
      },
    ]);

    // A copy is a new room with its own address; the source address stays put.
    const copy = await owner("POST", `/boards/${board.id}/duplicate`);
    expect(copy.status).toBe(200);
    expect(copy.body.board.slug).toBeTruthy();
    expect(copy.body.board.slug).not.toBe("product-map");
    expect((await owner("GET", `/rooms/${copy.body.board.slug}`)).status).toBe(200);
    expect((await owner("GET", "/rooms/product-map")).body.room.id).toBe(board.id);

    // A second room cannot take either the current or the retired name.
    const second = await owner("POST", `/orgs/${orgId}/boards`, { title: "Other room" });
    const taken = await owner("PUT", `/boards/${second.body.board.id}/address`, {
      slug: "product-map",
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe("ADDRESS_TAKEN");
    expect(taken.body.suggestions.length).toBeGreaterThan(0);
    const retired = await owner("PUT", `/boards/${second.body.board.id}/address`, {
      slug: board.slug,
    });
    expect(retired.status).toBe(409);

    // A hard delete (account deletion, a purged room) leaves a tombstone: the address
    // never opens another room. The product's own DELETE is a trash, which the owner may
    // still open to restore, so the tombstone is exercised at the row.
    await store.pool.query("delete from boards where id = $1", [board.id]);
    expect((await owner("GET", "/rooms/product-map")).status).toBe(404);
    expect((await owner("GET", `/rooms/${board.slug}`)).status).toBe(404);
    expect(await store.getBoardAddress(board.id)).toBeNull();
  });

  it("opens a public link by address and keeps its password and expiry", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("address-link"),
      password,
      name: "Address Link",
    });
    const created = await owner("POST", `/orgs/${registered.body.org.id}/boards`, {
      title: "Address link room",
    });
    const board = created.body.board;

    await owner("PUT", `/boards/${board.id}/link`, { enabled: true });
    const guest = client();
    expect((await guest("GET", `/rooms/${board.slug}`)).status).toBe(200);

    // An expired link is inactive, exactly like a disabled one.
    await store.pool.query(
      "update board_links set expires_at = now() - interval '1 minute' where board_id = $1",
      [board.id],
    );
    expect((await guest("GET", `/rooms/${board.slug}`)).status).toBe(404);
    await store.pool.query("update board_links set expires_at = null where board_id = $1", [
      board.id,
    ]);

    await owner("PUT", `/boards/${board.id}/link`, { password: "long-password" });
    const locked = client();
    const required = await locked("GET", `/rooms/${board.slug}`);
    expect(required.status).toBe(401);
    expect(required.body.error).toBe("PASSWORD_REQUIRED");
    expect((await locked("POST", `/rooms/${board.slug}/link/unlock`, { password: "wrong" })).status).toBe(403);
    expect(
      (await locked("POST", `/rooms/${board.slug}/link/unlock`, { password: "long-password" })).status,
    ).toBe(200);
    expect((await locked("GET", `/rooms/${board.slug}`)).status).toBe(200);

    await owner("PUT", `/boards/${board.id}/link`, { enabled: false });
    expect((await locked("GET", `/rooms/${board.slug}`)).status).toBe(404);
  });

  it("refuses an address change from a signed-in stranger", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("address-guard"),
      password,
      name: "Address Guard",
    });
    const created = await owner("POST", `/orgs/${registered.body.org.id}/boards`, {
      title: "Guarded room",
    });
    const stranger = client();
    await stranger("POST", "/auth/register", {
      email: email("address-stranger"),
      password,
      name: "Stranger",
    });
    const denied = await stranger("PUT", `/boards/${created.body.board.id}/address`, {
      slug: "stolen-name",
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe("FORBIDDEN");
  });

  it("backfills one ASCII address for a room created before schema 49", async () => {
    const legacy = `legacy-${crypto.randomUUID()}`;
    await store.pool.query("insert into boards (id, title) values ($1, $2)", [
      legacy,
      "Старая комната",
    ]);
    await store.migrate();
    const { rows } = await store.pool.query(
      "select slug from board_addresses where board_id = $1 and retired_at is null",
      [legacy],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(rows[0].slug).toContain("staraya-komnata");

    // A second start is a no-op: the partial index keeps one current address.
    await store.migrate();
    const { rows: again } = await store.pool.query(
      "select count(*)::int as n from board_addresses where board_id = $1 and retired_at is null",
      [legacy],
    );
    expect(again[0].n).toBe(1);
  });

  it("refuses an address change from an editor", async () => {
    const owner = client();
    const registered = await owner("POST", "/auth/register", {
      email: email("address-editor-owner"),
      password,
      name: "Editor Owner",
    });
    const orgId = registered.body.org.id;
    const created = await owner("POST", `/orgs/${orgId}/boards`, {
      title: "Editor address room",
    });
    const editor = client();
    const editorReg = await editor("POST", "/auth/register", {
      email: email("address-editor"),
      password,
      name: "Editor",
    });
    const invite = await owner("POST", `/orgs/${orgId}/invitations`, {
      email: editorReg.body.user.email,
    });
    const token = new URL(invite.body.url).searchParams.get("invite");
    expect((await editor("POST", "/invitations/accept", { token })).status).toBe(200);
    const granted = await owner("POST", `/boards/${created.body.board.id}/grants`, {
      subjectType: "user",
      subjectId: editorReg.body.user.id,
      role: "editor",
    });
    expect(granted.status).toBe(200);
    const denied = await editor("PUT", `/boards/${created.body.board.id}/address`, {
      slug: "editor-name",
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe("FORBIDDEN");
  });

  it("lets exactly one room win a concurrent change to the same address", async () => {
    const first = `race-a-${crypto.randomUUID()}`;
    const second = `race-b-${crypto.randomUUID()}`;
    await store.createIamBoard({ id: first, orgId: null, teamId: null, ownerId: null, title: "Race A" });
    await store.createIamBoard({ id: second, orgId: null, teamId: null, ownerId: null, title: "Race B" });
    const settled = await Promise.all([
      store.changeBoardAddress({ boardId: first, slug: "race-address" }),
      store.changeBoardAddress({ boardId: second, slug: "race-address" }),
    ]);
    expect(settled.filter((result) => result.slug === "race-address")).toHaveLength(1);
    expect(settled.filter((result) => result.conflict)).toHaveLength(1);
    // The loser keeps the address it already had; neither room is left without one.
    const firstAddress = await store.getBoardAddress(first);
    const secondAddress = await store.getBoardAddress(second);
    expect([firstAddress, secondAddress].filter((slug) => slug === "race-address")).toHaveLength(1);
    expect(firstAddress).toBeTruthy();
    expect(secondAddress).toBeTruthy();
  });
});
