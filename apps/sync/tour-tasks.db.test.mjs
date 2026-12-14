import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { agentTask, assertTaskGrant, startTask, taskCommand } from "./pg/tour-tasks.mjs";
import { listTours, runTourCommand } from "./pg/tours.mjs";
import { buildTourSnapshot } from "./tour-snapshot.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const store = (await testDatabaseStore("personal agent tour assignments"))?.store;
afterAll(() => store?.close());

async function setup() {
  const id = randomUUID();
  const user = await store.createUser({
    email: id + "@example.test", name: "Manager", handle: "manager-" + id.slice(0, 8), passwordHash: "fixture",
  });
  const { org, team } = await store.createOrgWithOwner({ name: "Studio", slug: "t-" + id, userId: user.id });
  const orgId = org.id;
  const room = async (widgetId) => {
    const boardId = "room-" + randomUUID();
    await store.createIamBoard({ id: boardId, orgId, teamId: team.id, ownerId: user.id, title: "Room" });
    const doc = await store.withTenant(orgId, () => store.roomDocument(boardId));
    doc.getMap("widgets").set(widgetId, { id: widgetId, type: "frame", title: "Details", x: 1, y: 1, width: 50, height: 50 });
    return boardId;
  };
  const boardId = await room("main");
  const sourceIds = [await room("fact"), await room("other")];
  const actor = { orgId, boardId, actorId: user.id, sessionId: randomUUID() };
  const stepId = randomUUID();
  const original = {
    schema: 1, title: "Original", goal: "Review", locale: "en", tourId: randomUUID(), revision: null,
    order: [stepId], byId: { [stepId]: {
      stepId, caption: "Intro", title: "", seconds: 15, target: { kind: "widget", widgetId: "main" },
    } },
  };
  const save = async tour => (await runTourCommand({
    store, ...actor, authorize: () => orgId, input: { action: "save", requestId: randomUUID(), tour },
  })).tour;
  const base = await save(original);
  const options = {
    ...actor, sourceIds, baseTourId: base.tourId, baseRevision: base.revision, seconds: 10,
    audience: "Readers", goal: "Find the next step",
  };
  const task = await startTask(store, options);
  const { taskId, tourId, grantId } = task;
  const agent = (tool, params = {}, grant = grantId) => store.withTenant(orgId, () =>
    agentTask(store, grant, tool, { taskId, tourId, ...params }));
  const manager = (action, args, who) => taskCommand(store, {
    ...actor, ...who, input: { action, requestId: randomUUID(), taskId, ...args },
  });
  const params = {
    baseRevision: base.revision, idempotencyKey: randomUUID(),
    draft: { ...original, tourId, title: "Private proposed title" },
    sourceRefs: [{ stepId, boardId: sourceIds[0], widgetId: "fact" }],
  };
  const list = () => listTours(store, orgId, boardId);
  return { ...actor, task, agent, manager, params, stepId, list, save, base, options };
}

(store ? describe : describe.skip)("personal tour proposals (ADR-348)", () => {
  it("rejects timed proposals before legacy tools can flatten their tracks", async () => {
    const { agent, params, stepId } = await setup();
    const draft = params.draft;
    draft.schema = 2;
    const step = draft.byId[stepId];
    delete step.seconds;
    Object.assign(step, { durationMs: 15000, accents: [], captions: [] });
    await expect(agent("validate_tour_draft", params)).rejects.toMatchObject({ code: "BAD_INPUT" });
  });

  it("saves only the reviewed copy, once, and closes all grants without publishing", async () => {
    const { task, agent, base, params, manager, list, orgId, boardId } = await setup();
    expect(await agent("read_tour")).toMatchObject({ base, audience: "Readers" });
    expect(await agent("validate_tour_draft", params)).toEqual({
      valid: true, seconds: 15, warnings: ["DURATION_EXCEEDED"], sourceCount: 1,
    });
    const [one, two] = await Promise.all([agent("save_tour_draft", params), agent("save_tour_draft", params)]);
    expect(two).toEqual(one);
    expect(one.status).toBe("pending_review");
    expect(await list()).toEqual([base]);
    const edit = { ...params, draft: { ...params.draft, title: "Changed title" } };
    await expect(agent("save_tour_draft", edit)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const next = await agent("save_tour_draft", { ...edit, idempotencyKey: "next" });
    expect(await agent("save_tour_draft", params)).toEqual(one);
    expect(await manager("review")).toMatchObject({
      proposal: { digest: next.digest, imported: false, sourceRefs: params.sourceRefs },
    });
    await expect(manager("accept", one)).rejects.toMatchObject({ code: "TOUR_CONFLICT" });
    await expect(manager("review", {}, { actorId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    const { tour } = await manager("accept", next);
    expect(tour.title).toBe("Changed title");
    expect(await list()).toEqual([base, tour]);
    const doc = await store.withTenant(orgId, () => store.roomDocument(boardId));
    const guest = buildTourSnapshot(doc, tour);
    expect(guest.tour.title).toBe("Changed title");
    expect(guest.widgets).toHaveLength(1);
    // Neither the saved tour nor its guest projection carries task provenance.
    for (const value of [tour, guest]) {
      const encoded = JSON.stringify(value);
      for (const marker of [task.taskId, task.token, "sourceRefs", "fact", ...task.sources.map(s => s.boardId)]) {
        expect(encoded).not.toContain(marker);
      }
    }
    await expect(agent("read_tour")).rejects.toMatchObject({ status: 404 });
    for (const id of [boardId, ...task.sources.map(s => s.boardId)]) {
      expect(await store.listExternalAgentGrants(id)).toEqual([]);
    }
    const audits = (await store.pool.query("select * from audit_events where org_id=$1", [orgId])).rows;
    expect(audits.map(e => e.action)).toContain("board.tour_task.accept");
    for (const text of [params.draft.title, task.token, task.sources[0].token, "Changed title"]) {
      expect(JSON.stringify(audits)).not.toContain(text);
    }
    expect((await store.pool.query("select 1 from tour_publications where board_id=$1", [boardId])).rowCount).toBe(0);
  });

  it("retries a lost acceptance only for the same author and still-current saved route", async () => {
    const { agent, manager, params, save, list, boardId } = await setup();
    const accepted = { ...await agent("save_tour_draft", params), requestId: randomUUID() };
    const first = await manager("accept", accepted);
    expect(await manager("accept", accepted)).toEqual(first);
    expect(await list()).toHaveLength(2);
    await expect(manager("accept", { ...accepted, digest: "different" })).rejects.toMatchObject({ status: 409 });
    await expect(manager("accept", { ...accepted, taskId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    await expect(manager("accept", { ...accepted, requestId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    await expect(manager("accept", accepted, { actorId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    await store.pool.query("update boards set frozen_at=now() where id=$1", [boardId]);
    await expect(manager("accept", accepted)).rejects.toMatchObject({ status: 404 });
    await store.pool.query("update boards set frozen_at=null where id=$1", [boardId]);
    await save({ ...first.tour, title: "Updated" });
    await expect(manager("accept", accepted)).rejects.toMatchObject({ status: 409 });
    const receipt = await store.pool.query("select result from command_runs where board_id=$1", [boardId]);
    expect(JSON.stringify(receipt.rows)).not.toContain(params.draft.title);
  });

  it("denies foreign rooms, swapped grants, wrong references and outside targets on both write paths", async () => {
    const { task, params, options, agent, manager, stepId } = await setup();
    const foreign = await setup();
    await expect(startTask(store, { ...options, sourceIds: [foreign.boardId] })).rejects.toMatchObject({ status: 404 });
    await expect(agent("read_tour", {}, task.sources[0].grantId)).rejects.toMatchObject({ status: 404 });
    await expect(agent("read_tour", { taskId: foreign.task.taskId })).rejects.toMatchObject({ status: 404 });
    const ref = params.sourceRefs[0];
    for (const bad of [{ ...ref, boardId: foreign.boardId }, { ...ref, widgetId: "unknown" }]) {
      await expect(agent("save_tour_draft", { ...params, sourceRefs: [bad] })).rejects.toMatchObject({ stepId });
    }
    params.draft.byId[stepId].target.widgetId = "fact";
    await expect(agent("save_tour_draft", params)).rejects.toMatchObject({ code: "TOUR_TARGET_MISSING", stepId });
    await expect(manager("import", params)).rejects.toMatchObject({ code: "TOUR_TARGET_MISSING", stepId });
    expect(await manager("review")).toEqual({ proposal: null });
  });

  it.each(["read", "save"])("revoking the second source after %s blocks the entire assignment", async stage => {
    const { task, orgId, params, agent, manager, list } = await setup();
    await agent("read_tour");
    const proposal = stage === "save" ? await agent("save_tour_draft", params) : {};
    const source = task.sources[1];
    await store.revokeExternalAgentGrant(source.boardId, source.grantId);
    await expect(store.withTenant(orgId, () => assertTaskGrant(store, task.sources[0].grantId)))
      .rejects.toMatchObject({ status: 404 });
    await expect(agent("save_tour_draft", params)).rejects.toMatchObject({ status: 404 });
    await expect(manager("review")).rejects.toMatchObject({ status: 404 });
    await expect(manager("accept", proposal)).rejects.toMatchObject({ status: 404 });
    expect(await list()).toHaveLength(1);
    await manager("cancel");
  });

  it.each(["source", "route", "target"])("leaves manual changes intact after %s conflict", async which => {
    const { task, boardId, params, agent, manager, list, save, base } = await setup();
    const proposal = await agent("save_tour_draft", params);
    const changed = which === "route" ? await save({ ...base, title: "Human edit" }) : base;
    if (which !== "route") {
      const doc = await store.roomDocument(which === "target" ? boardId : task.sources[0].boardId);
      doc.getMap("widgets").set("extra", { type: "frame", id: "extra" });
    }
    await expect(manager("accept", proposal)).rejects.toMatchObject({ code: "TOUR_CONFLICT" });
    await expect(agent("save_tour_draft", params)).rejects.toMatchObject({ code: "TOUR_CONFLICT" });
    expect(await list()).toEqual([changed]);
    await manager("cancel");
  });

  it("rolls back acceptance if the audit fails and records no provenance for a manual import", async () => {
    const { manager, params, list } = await setup();
    const { proposal } = await manager("import", { draft: params.draft });
    expect(proposal).toMatchObject({ imported: true, sourceRefs: [] });
    const record = store.recordAudit.bind(store);
    const spy = vi.spyOn(store, "recordAudit").mockImplementation(event => {
      if (event.action === "board.tour_task.accept") throw new Error("audit down");
      return record(event);
    });
    try {
      await expect(manager("accept", proposal)).rejects.toThrow("audit down");
    } finally {
      spy.mockRestore();
    }
    expect(await list()).toHaveLength(1);
    expect(await manager("review")).toEqual({ proposal });
    await manager("accept", proposal);
    expect(await list()).toHaveLength(2);
  });

  it("allows cancellation after downgrade and closes reads on lost room authority", async () => {
    const { manager, agent, orgId, task } = await setup();
    await store.pool.query("update boards set frozen_at=now() where id=$1", [task.sources[0].boardId]);
    await expect(agent("read_tour")).rejects.toMatchObject({ status: 404 });
    await store.pool.query("update boards set frozen_at=null where org_id=$1", [orgId]);
    vi.stubEnv("REMO_BILLING", "on");
    try {
      await expect(manager("review")).rejects.toMatchObject({ status: 402 });
      await manager("cancel");
      await expect(agent("read_tour")).rejects.toMatchObject({ status: 404 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("checks expiry before cleanup and purges private proposals", async () => {
    const { manager, task, agent, params } = await setup();
    await agent("save_tour_draft", params);
    await store.pool.query("update tour_tasks set expires_at=now() where task_id=$1", [task.taskId]);
    await expect(manager("review")).rejects.toMatchObject({ status: 404 });
    await store.purgeExpiredPublications();
    expect((await store.pool.query("select 1 from tour_tasks where task_id=$1", [task.taskId])).rowCount).toBe(0);
  });
});
