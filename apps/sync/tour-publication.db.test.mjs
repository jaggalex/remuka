// ADR-343: test-only release builder. No room command or external endpoint is installed.
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { testDatabaseStore } from "./test-db.mjs";
import { Y } from "./y.mjs";
import { buildBoardBackup } from "./backup.mjs";

const store = (await testDatabaseStore("tour publication"))?.store;
afterAll(() => store?.close());

function prepare(source, route) {
  const ids = new Map();
  const widgets = source.getMap("widgets");
  for (const step of route.steps) {
    const item = widgets.get(step.target);
    if (!item) throw new Error("missing target");
    if (!["sticky_note", "frame"].includes(item.type)) throw new Error("unsupported target");
    if (![item.x, item.y, item.width, item.height].every(Number.isFinite)) throw new Error("invalid geometry");
    if (!ids.has(step.target)) ids.set(step.target, randomUUID());
  }
  // Never clone Yjs histories. Deliberately copy only the supported projection.
  const result = new Y.Doc();
  for (const [key, id] of ids) {
    const { type, x, y, width, height, title } = widgets.get(key);
    const widget = { id, type, x, y, width, height };
    if (type === "frame" && typeof title === "string") widget.title = title;
    result.getMap("widgets").set(id, widget);
    if (type === "sticky_note") {
      const text = source.getMap("texts").get(key);
      if (!(text instanceof Y.Text)) throw new Error("missing front");
      const plain = text
        .toDelta()
        .map((op) => {
          if (typeof op.insert !== "string") throw new Error("unsupported embed");
          return op.insert;
        })
        .join("");
      result.getMap("texts").set(id, new Y.Text(plain));
    }
  }
  const steps = route.steps.map(({ stepId, target, caption }) => ({
    stepId,
    target: ids.get(target),
    caption,
  }));
  return { state: Y.encodeStateAsUpdate(result), steps };
}

async function person() {
  const key = randomUUID();
  return store.createUser({
    email: key + "@example.test",
    name: "Fixture",
    handle: "test-" + key.slice(0, 8),
    passwordHash: "fixture",
  });
}

it.skipIf(!store)(
  "reopens only the selected public fronts in a fresh room without source history or comments",
  async () => {
    const owner = await person();
    const colleague = await person();
    const employee = await person();
    const other = await person();
    const workspace = (user) =>
      store.createOrgWithOwner({
        name: "T0",
        slug: "org-" + randomUUID(),
        userId: user.id,
      });
    const a = await workspace(owner);
    const b = await workspace(other);
    const create = async (space, user) => {
      const id = "t0-" + randomUUID();
      await store.createIamBoard({
        id,
        orgId: space.org.id,
        teamId: space.team.id,
        ownerId: user.id,
        title: "Fixture",
      });
      return id;
    };
    await store.withTenant(b.org.id, async () => {
      const closed = await create(b, other);
      (await store.roomDocument(closed)).getMap("meta").set("title", "PRIVATE_FOREIGN");
      expect(await store.flushRoom(closed)).toBe(true);
    });
    await store.withTenant(a.org.id, async () => {
      await store.pool.query("INSERT INTO org_memberships (org_id,user_id) VALUES ($1,$2),($1,$3)", [
        a.org.id,
        colleague.id,
        employee.id,
      ]);
      const extra = await create(a, owner);
      (await store.roomDocument(extra)).getMap("meta").set("title", "PRIVATE_SOURCE");
      expect(await store.flushRoom(extra)).toBe(true);
      const boardId = await create(a, owner);
      await store.putGrant({
        boardId,
        subjectType: "user",
        subjectId: colleague.id,
        role: "editor",
        grantedBy: owner.id,
      });
      await store.putGrant({
        boardId,
        subjectType: "user",
        subjectId: employee.id,
        role: "viewer",
        grantedBy: owner.id,
      });
      const source = await store.roomDocument(boardId);
      const widgets = source.getMap("widgets");
      const texts = source.getMap("texts");
      const geometry = { x: 50, y: 50, width: 160, height: 120 };
      widgets.set("frame", { ...geometry, id: "frame", type: "frame", title: "Project" });
      widgets.set("note", { ...geometry, id: "note", type: "sticky_note", link: "PRIVATE_LINK" });
      texts.set("note", new Y.Text("PRIVATE_OLD"));
      texts.set("note#back", new Y.Text("PRIVATE_BACK"));
      const fileId = randomUUID();
      widgets.set("photo", { ...geometry, id: "photo", type: "image", fileId });
      widgets.set("gone", { ...geometry, id: "gone", type: "sticky_note" });
      source.getMap("meta").set("title", "PRIVATE_TITLE");
      const version = (name) => store.saveBoardVersion({ boardId, orgId: a.org.id, actorId: owner.id, name });
      await version("Before");
      widgets.delete("gone");
      const front = texts.get("note");
      front.delete(0, front.length);
      front.insert(0, "Next step", { link: "PRIVATE_MARK" });
      await store.createCommentThread({
        boardId,
        authorId: owner.id,
        authorName: "Team",
        authorHandle: owner.handle,
        body: "PRIVATE_THREAD",
        anchor: { kind: "widget", widgetId: "note" },
      });
      const route = {
        tourId: randomUUID(),
        steps: [
          { stepId: randomUUID(), target: "frame", caption: "Overview" },
          { stepId: randomUUID(), target: "note", caption: "Read", source: "PRIVATE_EVIDENCE" },
        ],
      };
      const internal = {
        tourId: randomUUID(),
        steps: [{ stepId: randomUUID(), target: "note", caption: "PRIVATE_ROUTE" }],
      };
      source.getArray("presentation").push(["frame", "note"]);
      source.getMap("meta").set("internalExample", internal);
      await version("After");
      expect(await store.listBoardVersions(boardId)).toHaveLength(2);
      expect(JSON.stringify(await store.listCommentThreads(boardId))).toContain("PRIVATE_THREAD");
      const frozen = new Y.Doc();
      Y.applyUpdate(frozen, await store.readBoardState(boardId));
      expect(frozen.getMap("texts").get("note#back").toString()).toBe("PRIVATE_BACK");
      for (const target of ["gone", "photo"]) {
        expect(() => prepare(frozen, { steps: [{ target }] })).toThrow(
          target === "gone" ? "missing target" : "unsupported target",
        );
      }
      const release = prepare(frozen, route);
      const pubId = await create(a, owner);
      Y.applyUpdate(await store.roomDocument(pubId), release.state);
      expect(await store.flushRoom(pubId)).toBe(true);
      front.insert(0, "PRIVATE_LATER");
      expect(await store.flushRoom(boardId)).toBe(true);
      const state = await store.readBoardState(pubId);
      const copy = new Y.Doc();
      Y.applyUpdate(copy, state);
      expect([...copy.share.keys()].sort()).toEqual(["texts", "widgets"]);
      const [frame, note] = release.steps.map((s) => s.target);
      expect(copy.getMap("widgets").toJSON()).toEqual({
        [frame]: { ...geometry, id: frame, type: "frame", title: "Project" },
        [note]: { ...geometry, id: note, type: "sticky_note" },
      });
      expect(copy.getMap("texts").get(note).toDelta()).toEqual([{ insert: "Next step" }]);
      const comments = await store.listCommentThreads(pubId);
      expect(comments).toEqual([]);
      expect(await store.listBoardVersions(pubId)).toEqual([]);
      expect(await store.listGrants(pubId)).toEqual([]);
      await checkGuestScope(pubId, release.steps[1].stepId);
      const backup = buildBoardBackup({ state, boardId: pubId, comments });
      const output = JSON.stringify([backup, release.steps]) + Buffer.from(state).toString();
      for (const forbidden of ["PRIVATE_", fileId, boardId, colleague.id, internal.tourId])
        expect(output).not.toContain(forbidden);
    });
  },
);

// Candidate query only. T3 still needs real session validation and access checks.
async function checkGuestScope(publication, step) {
  const sql = await store.pool.connect();
  try {
    await sql.query("BEGIN");
    await sql.query(`CREATE TEMP TABLE feedback_probe (
      publication text, step uuid, session uuid, signature text, body text
    ) ON COMMIT DROP`);
    const first = randomUUID();
    const second = randomUUID();
    await sql.query(
      `INSERT INTO feedback_probe VALUES
      ($1,$2,$3,'Елена','First'), ($1,$2,$4,'Елена','Second')`,
      [publication, step, first, second],
    );
    const read = async (session, id = publication) =>
      (
        await sql.query("SELECT body FROM feedback_probe WHERE publication=$1 AND step=$2 AND session=$3", [
          id,
          step,
          session,
        ])
      ).rows;
    expect(await read(first)).toEqual([{ body: "First" }]);
    expect(await read(second)).toEqual([{ body: "Second" }]);
    expect(await read(first, randomUUID())).toEqual([]);
    expect(await read(randomUUID())).toEqual([]);
  } finally {
    await sql.query("ROLLBACK");
    sql.release();
  }
}
