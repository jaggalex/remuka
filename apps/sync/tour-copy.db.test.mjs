import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { handleOrgRoutes } from "./iam-api-org.mjs";
import { listTours } from "./pg/tours.mjs";
import { testDatabaseStore } from "./test-db.mjs";
import { copyPublication } from "./tour-copy.mjs";
import { Y } from "./y.mjs";

const store = (await testDatabaseStore("copy a tour"))?.store;
afterAll(() => store?.close());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function workspace() {
  const user = await store.createUser({
    email: randomUUID() + "@example.test",
    name: "Recipient",
    handle: "test-" + randomUUID().slice(0, 8),
    passwordHash: "fixture",
  });
  const { org } = await store.createOrgWithOwner({
    name: "Team",
    slug: "org-" + randomUUID(),
    userId: user.id,
  });
  return { orgId: org.id, userId: user.id };
}

async function fixture() {
  const owner = await workspace();
  const recipient = await workspace();
  const note = randomUUID();
  const frame = randomUUID();
  const geometry = { x: 50, y: 50, width: 160, height: 120, parentId: null };
  const steps = [{ kind: "overview" }, { kind: "widget", widgetId: frame }].map((target) => ({
    stepId: randomUUID(),
    title: "",
    caption: "",
    seconds: 8,
    target,
    point: note,
  }));
  const tour = {
    schema: 1,
    title: "Для новичка",
    goal: "",
    tourId: randomUUID(),
    revision: randomUUID(),
    locale: "ru",
    order: steps.map((s) => s.stepId),
    byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
  };
  const snapshot = {
    schema: 1,
    tour,
    widgets: [
      { ...geometry, id: frame, type: "frame", title: "Overview" },
      {
        ...geometry,
        id: note,
        type: "sticky_note",
        style: { color: "#ffaa22" },
        rotation: 5,
        content: "Read me",
      },
    ],
  };
  const publication = {
    org_id: owner.orgId,
    publication_id: randomUUID(),
    allow_copy: true,
    expires_at: new Date(Date.now() + 60000),
    snapshot,
  };
  const requestId = randomUUID();
  // The HTTP service tests cover capability lookup and locking the release.
  const run = (overrides = {}) =>
    store.withTenant(owner.orgId, async () => {
      await store.pool.query("begin");
      try {
        const result = await copyPublication({
          store,
          publication,
          ...recipient,
          requestId,
          stepId: tour.order[1],
          ...overrides,
        });
        const tenant = await store.pool.query("select current_setting('app.org_id') as id");
        expect(tenant.rows[0].id).toBe(owner.orgId);
        await store.pool.query("commit");
        return result;
      } catch (error) {
        await store.pool.query("rollback");
        throw error;
      }
    });
  return {
    ...recipient,
    owner,
    snapshot,
    publication,
    run,
    dest: (fn) => store.withTenant(recipient.orgId, fn),
  };
}

describe.skipIf(!store)("copy a frozen release", () => {
  it("makes an ordinary POST /orgs/:id/boards wait for an uncommitted fifth room", async () => {
    vi.stubEnv("REMO_BILLING", "on");
    const { run, orgId, userId, dest } = await fixture();
    const create = () =>
      dest(async () => {
        const reply = {};
        await handleOrgRoutes({
          store,
          method: "POST",
          parts: ["orgs", orgId, "boards"],
          url: new URL("/orgs/" + orgId + "/boards", "http://localhost"),
          request: [Buffer.from(JSON.stringify({ title: "Ordinary" }))],
          response: {
            writeHead(status) {
              reply.status = status;
            },
            end(value) {
              reply.body = JSON.parse(value);
            },
          },
          requireUser: () => ({ id: userId }),
          membershipOf: store.getOrgMembership.bind(store),
          audit: store.recordAudit.bind(store),
        });
        return reply;
      });
    expect((await create()).status).toBe(201);
    for (let i = 0; i < 3; i++) await run({ requestId: randomUUID() });

    // Hold the copy inside its transaction. A count outside the lock would
    // still read four rooms, admit the ordinary create and leave six rooms.
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    const audit = store.recordAudit.bind(store);
    vi.spyOn(store, "recordAudit").mockImplementationOnce(async (event) => {
      await audit(event);
      const {
        rows: [row],
      } = await store.pool.query("select pg_backend_pid() as pid");
      pending.resolve(row.pid);
      await release.promise;
    });
    const copying = run();
    const pid = await Promise.race([pending.promise, copying]);
    const ordinary = create();
    try {
      await vi.waitFor(
        async () => {
          const blocked = await store.pool.query(
            "select 1 from pg_locks where not granted and locktype='advisory' and $1=any(pg_blocking_pids(pid))",
            [pid],
          );
          expect(blocked.rowCount).toBe(1);
        },
        { timeout: 2500 },
      );
    } finally {
      release.resolve();
      await copying;
    }
    expect(await ordinary).toMatchObject({
      status: 402,
      body: { error: "PLAN_LIMIT", limit: "rooms", current: 5, max: 5, plan: "free" },
    });
    expect(await dest(() => store.activeRoomCount(orgId))).toBe(5);
  });

  it("creates one private room with fresh IDs, an editable tour and the requested focus", async () => {
    const { run, dest, snapshot, orgId, userId } = await fixture();
    snapshot.schema = 2;
    const frontVisual = { kind: "art", key: "v1/rocket" };
    snapshot.widgets[1].frontVisual = frontVisual;
    snapshot.widgets.push({
      id: randomUUID(), type: "text", parentId: snapshot.widgets[0].id,
      x: 0, y: 0, width: 150, height: 60, content: "Inside the slide",
    });
    const [result, retry] = await Promise.all([run(), run()]);
    expect(retry).toEqual(result);
    await expect(run({ stepId: snapshot.tour.order[0] })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    await dest(async () => {
      const { boardId, slug, tourId, stepId } = result;
      expect(slug).toBeTruthy();
      expect(await store.activeRoomCount(orgId)).toBe(1);
      const board = (await store.pool.query("select * from boards where id=$1", [boardId])).rows[0];
      expect(board).toMatchObject({ owner_id: userId, org_id: orgId, visibility: "private" });
      expect(await store.listGrants(boardId)).toEqual([]);
      expect(await store.listCommentThreads(boardId)).toEqual([]);
      const audit = (await store.pool.query("select * from audit_events where board_id=$1", [boardId])).rows;
      expect(audit).toMatchObject([{ actor_id: userId, action: "board.tour.copy", subject: tourId }]);
      const tours = await listTours(store, orgId, boardId);
      expect(tours).toHaveLength(1);
      const [tour] = tours;
      expect(tour.tourId).toBe(tourId);
      expect(tour.order[1]).toBe(stepId);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, await store.readBoardState(boardId));
      const widgets = doc.getMap("widgets");
      const { target, point } = tour.byId[stepId];
      expect(widgets.size).toBe(3);
      const child = [...widgets.values()].find(w => w.type === "text");
      expect(child.parentId).toBe(target.widgetId);
      expect(doc.getMap("texts").get(child.id).toString()).toBe("Inside the slide");
      expect(widgets.get(target.widgetId)).toMatchObject({ type: "frame", title: "Overview" });
      expect(widgets.get(point)).toMatchObject({
        frontVisual,
        type: "sticky_note",
        style: { color: "#ffaa22" },
        rotation: 5,
      });
      expect(doc.getMap("texts").get(point).toDelta()).toEqual([{ insert: "Read me" }]);
      expect(
        (await store.pool.query("select * from widgets where board_id=$1", [boardId])).rows,
      ).toHaveLength(snapshot.widgets.length);
      const original = [
        snapshot.tour.tourId,
        snapshot.tour.revision,
        ...snapshot.tour.order,
        ...snapshot.widgets.map((w) => w.id),
      ];
      for (const id of original) expect(JSON.stringify([tour, widgets.toJSON(), audit])).not.toContain(id);
      doc.destroy();
    });
  });

  it("checks destination membership on every attempt, including retries", async () => {
    const { run, owner, orgId, dest, publication } = await fixture();
    await expect(run({ publication: { ...publication, allow_copy: false } })).rejects.toMatchObject({
      status: 403,
    });
    await expect(run({ userId: owner.userId })).rejects.toMatchObject({ status: 404 });
    await expect(run({ stepId: randomUUID() })).rejects.toMatchObject({ code: "BAD_INPUT" });
    await dest(() => store.pool.query("update orgs set read_only_at=now() where id=$1", [orgId]));
    await expect(run()).rejects.toMatchObject({ code: "BOARD_CREATE_FORBIDDEN" });
    await dest(() => store.pool.query("update orgs set read_only_at=null where id=$1", [orgId]));
    await run();
    await dest(() =>
      store.pool.query("update org_memberships set relation='guest' where org_id=$1", [orgId]),
    );
    await expect(run()).rejects.toMatchObject({ code: "BOARD_CREATE_FORBIDDEN" });
    await dest(() => store.pool.query("update orgs set suspended_at=now() where id=$1", [orgId]));
    await expect(run()).rejects.toMatchObject({ status: 404 });
  });

  it("rolls back the room and receipt on late expiry or audit failure", async () => {
    const { run, publication, orgId, dest } = await fixture();
    await expect(run({ publication: { ...publication, expires_at: new Date(0) } })).rejects.toMatchObject({
      status: 404,
    });
    vi.spyOn(store, "recordAudit").mockRejectedValueOnce(new Error("audit failure"));
    await expect(run()).rejects.toThrow("audit failure");
    expect(await dest(() => store.activeRoomCount(orgId))).toBe(0);
    await run();
    expect(await dest(() => store.activeRoomCount(orgId))).toBe(1);
  });

  it("serializes competing copies for the final free room and permits a retry when full", async () => {
    vi.stubEnv("REMO_BILLING", "on");
    const { run, orgId, dest } = await fixture();
    const first = await run();
    for (let index = 0; index < 3; index++) await run({ requestId: randomUUID() });
    const attempts = await Promise.allSettled([
      run({ requestId: randomUUID() }),
      run({ requestId: randomUUID() }),
    ]);
    expect(attempts.filter((item) => item.status === "rejected")).toMatchObject([
      { reason: { code: "PLAN_LIMIT", status: 402, problem: { current: 5, max: 5 } } },
    ]);
    expect(await run()).toEqual(first);
    expect(await dest(() => store.activeRoomCount(orgId))).toBe(5);
  });
});
