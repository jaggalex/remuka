import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildBoardBackup } from "./backup.mjs";
import { remapTourBackup } from "./backup-tours.mjs";
import { importTourBackup } from "./backup-tour-import.mjs";
import { handleIam } from "./iam-api.mjs";
import { testDatabaseStore } from "./test-db.mjs";
import { once } from "node:events";
import { WebSocket } from "ws";
import { guardPersistence } from "./failure-boundary.mjs";
import { accessForBoard, linkUnlockToken, sessionFromRequest } from "./iam-http.mjs";
import { attachWebSocket } from "./sync-websocket.mjs";
import { encoding, websocketUtils, Y } from "./y.mjs";

const store = (await testDatabaseStore("team tours"))?.store;
const suite = store ? describe : describe.skip;
let server;
let sockets;
let base;

beforeAll(async () => {
  if (!store) return;
  server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const handler = () => handleIam({ request, response, url, store });
    const board = url.pathname.split("/");
    try {
      const orgId = board[1] === "boards" ? await store.boardOrg(board[2]) : null;
      if (!await store.withTenant(orgId, handler)) response.writeHead(404).end("{}");
    } catch (error) {
      response.writeHead(500).end(JSON.stringify({ error: error.message }));
    }
  });
  const metrics = { inc() {} };
  websocketUtils.setPersistence(guardPersistence(store, { metrics }));
  sockets = attachWebSocket({
    server, store, metrics, sessionFromRequest, accessForBoard, linkUnlockToken,
    connections: { authBySocket: new WeakMap(), registerConnection() {}, unregisterConnection() {} },
    saveAcks: { queueSaveAck() {}, dropSocket() {} },
  }).wss;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (sockets) await new Promise((resolve) => sockets.close(resolve));
  websocketUtils.setPersistence(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  await store?.close();
});

function client() {
  let cookie = "";
  const request = async (method, path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method, body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
    });
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return { status: response.status, body: await response.json() };
  };
  request.socket = (boardId) => new WebSocket(base.replace("http:", "ws:") + "/" + boardId, {
    headers: { Cookie: cookie },
  });
  return request;
}

async function register() {
  const api = client();
  const email = randomUUID() + "@example.com";
  const user = await api("POST", "/auth/register", { name: "Team", password: "correct horse battery", email });
  expect(user.status).toBe(201);
  return { api, email, orgId: user.body.org.id, userId: user.body.user.id };
}

async function room() {
  const owner = await register();
  const board = await owner.api("POST", "/orgs/" + owner.orgId + "/boards", { title: "Tours" });
  expect(board.status).toBe(201);
  const boardId = board.body.board.id;
  const path = "/boards/" + boardId;
  const endpoint = path + "/tours";
  const doc = await store.withTenant(owner.orgId, () => store.roomDocument(boardId));
  doc.getMap("widgets").set("frame", {
    id: "frame", type: "frame", x: 100, y: 50, width: 120, height: 100,
    layout: { kind: "table", columns: [{ id: "a" }], rows: [{ id: "b" }] },
  });
  doc.getArray("presentation").push(["frame"]);
  return {
    owner, doc, path, boardId, endpoint,
    list: () => owner.api("GET", endpoint), send: (input) => owner.api("POST", endpoint, input),
  };
}

function draft() {
  const steps = [
    { kind: "overview" },
    { kind: "widget", widgetId: "frame" },
    { kind: "cell", frameId: "frame", rowId: "b", columnId: "a" },
    { kind: "rect", x: -90, y: 25, w: 100, h: 70 },
  ].map((target) => ({ stepId: randomUUID(), title: "", caption: "", seconds: 15, target, point: "frame" }));
  return {
    schema: 1, title: "Для новичка", goal: "", tourId: randomUUID(), revision: null, locale: "ru",
    order: steps.map((step) => step.stepId), byId: Object.fromEntries(steps.map((step) => [step.stepId, step])),
  };
}

function save(tour) {
  return { action: "save", requestId: randomUUID(), tour };
}

suite("recorded team tours (ADR-344)", () => {
  it("keeps independent revisions outside Yjs and replays a save or delete without another audit", async () => {
    const { send, list, doc, boardId } = await room();
    const request = save(draft());
    const before = Y.encodeStateAsUpdate(doc);
    const first = await send(request);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const second = await send(save({ ...draft(), title: "Для заказчика" }));
    expect(second.status).toBe(200);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    doc.transact(() => {
      doc.getMap("tours").set(request.tour.tourId, { title: "Not an authorized route" });
      const widgets = doc.getMap("widgets");
      widgets.set("frame", { ...widgets.get("frame"), title: "Changed" });
    });
    expect((await list()).body.tours).toEqual([first.body.tour, second.body.tour]);
    expect(doc.getArray("presentation").toArray()).toEqual(["frame"]);
    const edits = await Promise.all(["A", "B"].map((title) => send(save({ ...first.body.tour, title }))));
    expect(edits.map((edit) => edit.status).sort()).toEqual([200, 409]);
    const current = edits.find((edit) => edit.status === 200).body.tour;
    expect(current.revision).not.toBe(first.body.tour.revision);
    expect(await send(request)).toEqual(first);
    expect((await send({ ...request, tour: draft() })).status).toBe(409);
    const remove = { action: "delete", tourId: current.tourId, revision: current.revision, requestId: randomUUID() };
    expect((await send({ ...remove, revision: first.body.tour.revision })).status).toBe(409);
    expect((await send(remove)).body).toEqual({ ok: true });
    expect((await send(remove)).body).toEqual({ ok: true });
    expect((await send(save(request.tour))).status).toBe(409);
    expect((await list()).body.tours).toEqual([second.body.tour]);
    const audit = await store.pool.query(
      "select action from audit_events where board_id=$1 and action like 'board.tour.%'", [boardId],
    );
    expect(audit.rows.map(({ action }) => action).sort()).toEqual([
      "board.tour.delete", "board.tour.save", "board.tour.save", "board.tour.save",
    ]);
  });

  it("ignores direct, mixed and delayed socket edits with real IAM and the persisted tour command", async () => {
    const { send, list, boardId, owner } = await room();
    const socket = owner.api.socket(boardId);
    const editor = new Y.Doc();
    const updates = [];
    editor.on("update", (update) => updates.push(update));
    const transmit = async (update) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint(encoder, 2);
      encoding.writeVarUint8Array(encoder, update);
      socket.send(encoding.toUint8Array(encoder));
      const pong = once(socket, "pong");
      socket.ping();
      await pong;
    };
    try {
      await once(socket, "open");
      await store.withRoomLock(boardId, async () => {});
      const live = websocketUtils.docs.get(boardId);
      expect(await store.roomDocument(boardId)).toBe(live);
      const saved = await send(save(draft()));
      expect(saved.status).toBe(200);
      const route = saved.body.tour;
      const forged = editor.getMap("tours");
      const widgets = editor.getMap("widgets");
      forged.set(route.tourId, "direct");
      await transmit(updates.shift());
      expect(live.getMap("tours").get(route.tourId)).toBe("direct");
      expect((await list()).body.tours).toEqual([route]);
      editor.transact(() => {
        widgets.set("ordinary", { id: "ordinary", type: "sticky_note" });
        forged.set(route.tourId, "mixed");
      });
      await transmit(updates.shift());
      expect(live.getMap("widgets").has("ordinary")).toBe(true);
      expect(live.getMap("tours").get(route.tourId)).toBe("mixed");
      expect((await list()).body.tours).toEqual([route]);
      widgets.set("dependency", { id: "dependency", type: "frame" });
      forged.set(route.tourId, "deferred");
      await transmit(updates.pop());
      // The delete set arrives immediately. Its replacement waits for the missing clock.
      expect(live.getMap("tours").has(route.tourId)).toBe(false);
      expect((await list()).body.tours).toEqual([route]);
      await transmit(updates.shift());
      expect(live.getMap("tours").get(route.tourId)).toBe("deferred");
      expect((await list()).body.tours).toEqual([route]);
      expect(live.getArray("presentation").toArray()).toEqual(["frame"]);
    } finally {
      editor.destroy();
      socket.terminate();
      await vi.waitFor(() => expect(websocketUtils.docs.has(boardId)).toBe(false));
      await store.withRoomLock(boardId, async () => {});
    }
  });

  it("rolls back both route and receipt if audit fails", async () => {
    const { list, send } = await room();
    const request = save(draft());
    const spy = vi.spyOn(store, "recordAudit").mockRejectedValueOnce(new Error("audit unavailable"));
    try {
      expect((await send(request)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect((await list()).body.tours).toEqual([]);
    expect((await send(request)).status).toBe(200);
    expect((await list()).body.tours).toHaveLength(1);
  });

  it("refuses link-only visitors, honors explicit roles and checks rights even on retries", async () => {
    const { owner, endpoint, path, send } = await room();
    const visitor = await register();
    const viewer = await register();
    const invite = await owner.api("POST", "/orgs/" + owner.orgId + "/invitations", { email: viewer.email });
    await viewer.api("POST", "/invitations/accept", { token: new URL(invite.body.url).searchParams.get("invite") });
    const grant = (role) => owner.api("POST", path + "/grants", {
      subjectType: "user", subjectId: viewer.userId, role,
    });
    expect((await send(save(draft()))).status).toBe(200);
    expect((await owner.api("PUT", path + "/link", { enabled: true })).status).toBe(200);
    expect((await client()("GET", endpoint)).status).toBe(401);
    expect((await visitor.api("GET", endpoint)).status).toBe(404);
    expect((await visitor.api("POST", endpoint, save(draft()))).status).toBe(404);
    expect((await grant("editor")).status).toBe(200);
    const request = save(draft());
    expect((await viewer.api("POST", endpoint, request)).status).toBe(200);
    expect((await grant("viewer")).status).toBe(200);
    expect((await viewer.api("GET", endpoint)).body.tours).toHaveLength(2);
    expect((await viewer.api("POST", endpoint, request)).status).toBe(403);
  });

  it("rejects extra fields, invalid order, broken targets and recycled step IDs", async () => {
    const { send, doc } = await room();
    const tour = draft();
    const [id, widget, cell] = tour.order;
    expect((await send(save({ ...tour, order: [id, id] }))).status).toBe(422);
    expect((await send(save({ ...tour, extra: true }))).status).toBe(422);
    tour.byId[id].seconds = 121;
    expect((await send(save(tour))).status).toBe(422);
    tour.byId[id].seconds = 15;
    tour.byId[cell].target.columnId = "removed";
    expect((await send(save(tour))).body).toMatchObject({ error: "TOUR_TARGET_MISSING", stepId: cell });
    tour.byId[cell].target.columnId = "a";
    const first = await send(save(tour));
    const changed = first.body.tour;
    const retarget = structuredClone(changed);
    retarget.byId[id].target = { kind: "widget", widgetId: "frame" };
    expect((await send(save(retarget))).body.error).toBe("TOUR_STEP_REPLACED");
    changed.order.shift();
    delete changed.byId[id];
    const next = await send(save(changed));
    expect((await send(save({ ...tour, revision: next.body.tour.revision }))).body.error).toBe("TOUR_STEP_RETIRED");
    doc.getMap("widgets").delete("frame");
    expect((await send(save(next.body.tour))).body).toMatchObject({ error: "TOUR_TARGET_MISSING", stepId: widget });
  });
});

suite("human review of a private tour proposal (ADR-348)", () => {
  async function setup() {
    const state = await room();
    const { owner, path, send } = state;
    const original = (await send(save(draft()))).body.tour;
    const task = (input, api = owner.api) => api("POST", path + "/tour-tasks", input);
    const start = {
      action: "start", baseTourId: original.tourId, baseRevision: original.revision,
      audience: "Новичок", goal: "Выбрать ячейку", seconds: 60, sourceIds: [],
    };
    return { ...state, task, start, original };
  }

  it("lists only managed rooms and binds all authority to the authenticated author", async () => {
    const { task, start, owner, boardId } = await setup();
    const extra = await owner.api("POST", "/orgs/" + owner.orgId + "/boards", { title: "Reference" });
    const source = extra.body.board.id;
    const foreign = await room();
    expect(await task({ action: "options" })).toEqual({
      status: 200, body: { sources: [{ boardId: source, title: "Reference" }] },
    });
    expect((await task(start, client())).status).toBe(401);
    expect((await task(start, foreign.owner.api)).status).toBe(404);
    for (const sourceIds of [[boardId], [source, source], ["a", "b", "c", "d", "e", "f"]]) {
      expect((await task({ ...start, sourceIds })).status).toBe(422);
    }
    expect((await task({ ...start, actorId: owner.userId })).status).toBe(422);
    expect((await task({ ...start, sourceIds: [foreign.boardId] })).status).toBe(404);
    const result = await task({ ...start, sourceIds: [source] });
    expect(result.status, JSON.stringify(result.body.error)).toBe(200);
    expect(result.body.sources.map((s) => s.boardId)).toEqual([source]);
    const { taskId } = result.body;
    const review = await task({ action: "review", taskId });
    expect(review.body.proposal).toBeNull();
    expect(JSON.stringify(review)).not.toContain("remo_room_");
    expect((await task({ action: "cancel", taskId }, foreign.owner.api)).status).toBe(404);
    expect((await task({ action: "cancel", taskId })).status).toBe(200);
    expect((await task({ action: "review", taskId })).status).not.toBe(200);
  });

  it("validates a manual draft, requires the reviewed digest and commits a separate route", async () => {
    const { task, start, list, original } = await setup();
    const { taskId, tourId } = (await task(start)).body;
    const tour = { ...draft(), title: "Обучение", tourId };
    const provide = (draft) => task({ action: "import", taskId, requestId: randomUUID(), draft });
    const broken = structuredClone(tour);
    broken.byId[broken.order[1]].target.widgetId = "foreign";
    expect((await provide(broken)).status).toBe(422);
    expect((await provide({ ...tour, sourceRefs: [] })).status).toBe(422);
    const offered = await provide(tour);
    expect(offered.status, JSON.stringify(offered.body)).toBe(200);
    const { proposal } = (await task({ action: "review", taskId })).body;
    expect(proposal.draft).toEqual(tour);
    expect((await list()).body.tours).toEqual([original]);
    const accept = { action: "accept", taskId, requestId: randomUUID(), digest: proposal.digest };
    expect((await task({ ...accept, digest: "0".repeat(64) })).status).toBe(409);
    const accepted = await task(accept);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.tour.tourId).toBe(tourId);
    expect((await list()).body.tours).toEqual([original, accepted.body.tour]);
    expect(JSON.stringify((await list()).body)).not.toContain(taskId);
  });

  it("keeps manual changes made after review and refuses to accept a stale proposal", async () => {
    const { task, start, send, list, original } = await setup();
    const { taskId, tourId } = (await task(start)).body;
    const saved = await task({ action: "import", taskId, requestId: randomUUID(), draft: { ...draft(), tourId } });
    const manual = structuredClone(original);
    manual.byId[manual.order[1]].caption = "Оставить эту правку";
    const current = await send(save(manual));
    const result = await task({ action: "accept", taskId, digest: saved.body.proposal.digest, requestId: randomUUID() });
    expect(result.status).toBe(409);
    expect((await list()).body.tours).toEqual([current.body.tour]);
  });
});

suite("timed tours and private review state (ADR-350)", () => {
  it("rolls back a checked revision if the document changes while the command awaits its audit", async () => {
    const { owner, endpoint, doc, list } = await room();
    const tour = draft();
    tour.schema = 2;
    for (const step of Object.values(tour.byId)) {
      delete step.seconds;
      Object.assign(step, { durationMs: 15000, accents: [], captions: [] });
    }
    const request = save(tour);
    const send = () => owner.api("POST", endpoint, request, { "x-remo-tour-schema": "2" });
    const record = store.recordAudit.bind(store);
    vi.stubEnv("REMO_TOUR_TIMING", "1");
    const spy = vi.spyOn(store, "recordAudit").mockImplementationOnce(async (audit) => {
      await record(audit);
      const widgets = doc.getMap("widgets");
      widgets.set("frame", { ...widgets.get("frame"), title: "Concurrent edit" });
    });
    try {
      expect((await send()).status).toBe(409);
      expect((await list()).body.tours).toEqual([]);
      expect((await send()).status).toBe(200);
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("blocks stale restore clients under the board lock even if only the destination has timed tours", async () => {
    const { owner, endpoint, doc, boardId } = await room();
    const headers = { "x-remo-tour-schema": "2" };
    const tour = { ...draft(), schema: 2, order: [], byId: {} };
    const bundle = remapTourBackup(buildBoardBackup({
      state: Y.encodeStateAsUpdate(doc), boardId, tours: [{ ...draft(), revision: randomUUID() }],
    }));
    const finish = vi.fn();
    const restore = supportsTiming => importTourBackup({
      store, boardId, orgId: owner.orgId, actorId: owner.userId, doc, bundle, fileIds: new Map(), finish, supportsTiming,
      getAccess: async () => ({
        session: { user: { id: owner.userId } }, resolved: { access: { capabilities: ["board.edit"] } },
      }),
    });
    vi.stubEnv("REMO_TOUR_TIMING", "1");
    try {
      const { body: saved } = await owner.api("POST", endpoint, save(tour), headers);
      expect(saved.tour.schema).toBe(2);
      const before = Y.encodeStateAsUpdate(doc);
      await expect(restore(false)).rejects.toMatchObject({ code: "TOUR_UPGRADE_REQUIRED" });
      vi.stubEnv("REMO_TOUR_TIMING", "0");
      await expect(restore(true)).rejects.toMatchObject({ code: "TOUR_TIMING_DISABLED" });
      expect(finish).not.toHaveBeenCalled();
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
      expect((await owner.api("GET", endpoint, undefined, headers)).body.tours).toEqual([saved.tour]);
      vi.stubEnv("REMO_TOUR_TIMING", "1");
      await restore(true);
      expect(finish).toHaveBeenCalledTimes(1);
      expect((await owner.api("GET", endpoint)).body.tours).toEqual(bundle.tours.items);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("guards incompatible writers and confirms only the dependencies actually reviewed", async () => {
    const { owner, endpoint, send, list, doc } = await room();
    const widgets = doc.getMap("widgets");
    const note = { id: "note", type: "sticky_note", x: 30, y: 50, width: 20, height: 30, content: "Before" };
    widgets.set(note.id, note);
    const stepId = randomUUID();
    const cue = {
      id: randomUUID(), startMs: 0, endMs: 400, effect: "dim", anchor: { kind: "widget", widgetId: "note" },
    };
    const step = {
      stepId, title: "", caption: "", durationMs: 1500, target: { kind: "overview" }, accents: [cue], captions: [],
    };
    const tour = { ...draft(), schema: 2, order: [stepId], byId: { [stepId]: step } };
    const request = save(tour);
    const api = input => owner.api(input ? "POST" : "GET", endpoint, input, { "x-remo-tour-schema": "2" });
    vi.stubEnv("REMO_TOUR_TIMING", "0");
    try {
      expect((await api(request)).status).toBe(403);
      vi.stubEnv("REMO_TOUR_TIMING", "1");
      expect((await send(request)).status).toBe(409);
      const result = await api(request);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      const first = result.body.tour;
      expect(await api(request)).toEqual(result);
      expect((await list()).status).toBe(409);
      const rebound = structuredClone(first);
      widgets.set("other", { ...note, id: "other" });
      rebound.byId[stepId].accents[0].anchor.widgetId = "other";
      expect((await api(save(rebound))).body).toMatchObject({ cueId: cue.id, error: "TOUR_ACCENT_REPLACED" });
      const downgrade = save({ ...draft(), tourId: tour.tourId, revision: first.revision });
      expect((await api(downgrade)).status).toBe(409);
      expect((await send(downgrade)).status).toBe(409);
      const second = (await api(save({ ...tour, tourId: randomUUID() }))).body.tour;
      const issues = async id => (await api()).body.reviews[id];
      expect(await issues(first.tourId)).toEqual([]);
      widgets.set(note.id, { ...note, content: "Updated" });
      const changed = await issues(first.tourId);
      expect(changed).toMatchObject([{ stepId, accentId: cue.id, status: "changed" }]);
      const edited = (await api(save({ ...first, title: "Edited caption" }))).body.tour;
      expect(await issues(first.tourId)).toEqual(changed);
      const review = ([{ key, digest }]) => ({ ...save(edited), reviewed: [{ key, digest }] });
      widgets.set(note.id, { ...note, content: "Final" });
      expect((await api(review(changed))).status).toBe(409);
      const accepted = await api(review(await issues(first.tourId)));
      expect(accepted.status).toBe(200);
      expect(await issues(first.tourId)).toEqual([]);
      expect(await issues(second.tourId)).toMatchObject([{ status: "changed" }]);
      widgets.delete(note.id);
      expect(await issues(first.tourId)).toMatchObject([{ status: "repair" }]);
      expect((await api(save(accepted.body.tour))).body).toMatchObject({ error: "TOUR_TARGET_MISSING", cueId: cue.id });
      widgets.set(note.id, { ...note, content: "Final" });
      expect(await issues(first.tourId)).toEqual([]);
      vi.stubEnv("REMO_TOUR_TIMING", "0");
      expect((await api()).body).toMatchObject({ timingEnabled: false, tours: [accepted.body.tour, second] });
      expect(JSON.stringify((await api()).body)).not.toContain("review_basis");
      expect((await api(save(accepted.body.tour))).status).toBe(403);
      const remove = { action: "delete", requestId: randomUUID(), tourId: first.tourId, revision: accepted.body.tour.revision };
      expect((await send(remove)).status).toBe(409);
      expect((await api(remove)).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
