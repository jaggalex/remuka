import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleIam } from "./iam-api.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const store = (await testDatabaseStore("tour releases"))?.store;
const suite = store ? describe : describe.skip;
let server;
let base;

beforeAll(async () => {
  if (!store) return;
  server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const handler = () => handleIam({ request, response, url, store });
    const board = url.pathname.split("/");
    try {
      const orgId = board[1] === "boards" ? await store.boardOrg(board[2]) : null;
      if (!(await store.withTenant(orgId, handler))) response.writeHead(404).end("{}");
    } catch (error) {
      response.writeHead(500).end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await store?.close();
});

function client(origin = () => base) {
  let cookie = "";
  const request = async (method, path, body, headers = {}) => {
    const response = await fetch(origin() + path, {
      method,
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Cookie: cookie, ...headers },
    });
    const received=response.headers.getSetCookie();
    if(received.length) cookie=received.map(line=>line.split(";")[0]).join("; ");
    if (path.includes("/publications")) expect(response.headers.get("cache-control")).toBe("no-store");
    return { status: response.status, body: await response.json() };
  };
  return request;
}

async function register() {
  const api = client();
  const email = randomUUID() + "@example.com";
  const user = await api("POST", "/auth/register", {
    name: "Team",
    password: "correct horse battery",
    email,
  });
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
    id: "frame",
    type: "frame",
    x: 100,
    y: 50,
    width: 120,
    height: 100,
  });
  doc.getArray("presentation").push(["frame"]);
  return {
    owner,
    doc,
    path,
    boardId,
    endpoint,
    list: () => owner.api("GET", endpoint),
    send: (input) => owner.api("POST", endpoint, input),
  };
}

function draft() {
  const steps = [
    { kind: "overview" },
    { kind: "widget", widgetId: "frame" },
    { kind: "rect", x: -90, y: 25, w: 100, h: 70 },
  ].map((target) => ({ stepId: randomUUID(), title: "", caption: "", seconds: 15, target, point: "frame" }));
  return {
    schema: 1,
    title: "Для новичка",
    goal: "",
    tourId: randomUUID(),
    revision: null,
    locale: "ru",
    order: steps.map((step) => step.stepId),
    byId: Object.fromEntries(steps.map((step) => [step.stepId, step])),
  };
}

function save(tour) {
  return { action: "save", requestId: randomUUID(), tour };
}

async function setup() {
  const source = await room();
  const { owner, path, send } = source;
  const endpoint = path + "/publications";
  const publish = (input, headers) => owner.api("POST", endpoint, { requestId: randomUUID(), ...input }, headers);
  const { tourId, revision } = (await send(save(draft()))).body.tour;
  const prepare = { action: "prepare", tourId, revision, allowCopy: true, days: 7 };
  const enable = () => publish({ action: "policy", enabled: true });
  return { ...source, endpoint, publish, enable, prepare };
}

function approve({ publicationId, hash }) {
  return { action: "activate", publicationId, hash, requestId: randomUUID() };
}
const guest = client();
const url = (link, action) => "/publications/" + link.publicationId + "/" + action;
const open = (link) => guest("POST", url(link, "open"), { key: link.key });

suite("frozen public tours", () => {
  it("requires a visual reader for both review and activation of an illustrated untimed route", async () => {
    const { publish, enable, prepare, doc } = await setup();
    await enable();
    const frontVisual = { kind: "art", key: "v1/goal" };
    doc.getMap("widgets").set("note", {
      id: "note", type: "sticky_note", parentId: "frame", x: 100, y: 50, width: 50, height: 50, frontVisual,
    });
    const headers = { "x-remo-tour-schema": "2" };
    const input = { ...prepare, includeFrameContents: true };
    expect((await publish(prepare)).body.snapshot.schema).toBe(1);
    expect((await publish(input)).body.error).toBe("TOUR_UPGRADE_REQUIRED");
    const preview = await publish(input, headers);
    expect(preview.body.snapshot).toMatchObject({ schema: 2, tour: { schema: 1 } });
    expect(preview.body.snapshot.widgets[1].frontVisual).toEqual(frontVisual);
    expect((await publish(approve(preview.body))).body.error).toBe("TOUR_UPGRADE_REQUIRED");
    expect((await publish(approve(preview.body), headers)).status).toBe(201);
  });

  it("rolls back timed issuance without revoking approved links and renews all copy identities", async () => {
    const { publish: legacy, enable, owner, path, doc } = await setup();
    await enable();
    const headers = { "x-remo-tour-schema": "2" };
    const publish = input => legacy(input, headers);
    const tour = draft();
    const id = tour.order[1];
    const span = { startMs: 1000, endMs: 1500 };
    const accent = { ...span, id: randomUUID(), effect: "outline", anchor: tour.byId[id].target };
    const title = "Short caption";
    const caption = { ...span, id: randomUUID(), text: title, linkedAccentId: accent.id };
    const step = { stepId: id, title: "", caption: "", target: accent.anchor, durationMs: 1500,
      accents: [accent], captions: [caption] };
    Object.assign(tour, { schema: 2, order: [id], byId: { [id]: step } });
    try {
      vi.stubEnv("REMO_TOUR_TIMING", "1");
      vi.stubEnv("REMO_TOUR_PUBLIC_TIMING", "0");
      const saved = await owner.api("POST", path + "/tours", save(tour), headers);
      expect(saved.status).toBe(200);
      const prepare = { action: "prepare", tourId: tour.tourId, revision: saved.body.tour.revision, allowCopy: true, days: 7 };
      expect((await publish(prepare)).status).toBe(403);
      vi.stubEnv("REMO_TOUR_PUBLIC_TIMING", "1");
      const preview = await publish(prepare);
      expect(preview.status).toBe(201);
      expect((await legacy(prepare)).body.error).toBe("TOUR_UPGRADE_REQUIRED");
      expect((await legacy(approve(preview.body))).body.error).toBe("TOUR_UPGRADE_REQUIRED");
      const link = (await publish(approve(preview.body))).body;
      const next = await publish(prepare);
      vi.stubEnv("REMO_TOUR_PUBLIC_TIMING", "0");
      expect((await publish(approve(next.body))).status).toBe(403);
      const frozen = (await open(link)).body.snapshot;
      expect(frozen).toEqual(preview.body.snapshot);
      const other = await register();
      const copy = { key: link.key, orgId: other.orgId, requestId: randomUUID() };
      vi.stubEnv("REMO_TOUR_TIMING", "0");
      expect((await other.api("POST", url(link, "copies"), copy)).status).toBe(404);
      vi.stubEnv("REMO_TOUR_TIMING", "1");
      const copied = await other.api("POST", url(link, "copies"), copy);
      expect(copied.status).toBe(201);
      const result = await other.api("GET", "/boards/" + copied.body.boardId + "/tours", undefined, headers);
      const route = result.body.tours[0];
      const clone = route.byId[copied.body.stepId];
      expect(clone.accents[0]).toMatchObject({ ...span, effect: "outline", anchor: clone.target });
      expect(clone.captions[0]).toMatchObject({ ...span, text: title, linkedAccentId: clone.accents[0].id });
      expect(result.body.reviews[route.tourId]).toEqual([]);
      const original = frozen.tour.byId[frozen.tour.order[0]];
      for (const old of [frozen.tour.tourId, original.stepId, original.accents[0].id, original.captions[0].id, original.target.widgetId])
        expect(JSON.stringify(route)).not.toContain(old);
      vi.stubEnv("REMO_TOUR_PUBLIC_TIMING", "1");
      doc.getMap("meta").set("title", "Changed");
      expect((await publish(approve(next.body))).status).toBe(409);
      expect((await open(link)).status).toBe(200);
      expect((await publish(approve((await publish(prepare)).body))).status).toBe(201);
      expect((await open(link)).status).toBe(404);
      doc.getMap("widgets").set("frame", { ...doc.getMap("widgets").get("frame"), title: "New" });
      expect((await publish(prepare)).body.error).toBe("TOUR_REVIEW_REQUIRED");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gates issuance, serves only the approved projection, supports authenticated copies and revokes", async () => {
    const { publish, owner, endpoint, prepare, enable, doc, boardId } = await setup();
    expect(await owner.api("GET", endpoint)).toMatchObject({
      status: 200,
      body: { enabled: false, canSetPolicy: true, publications: [] },
    });
    expect((await publish(prepare)).status).toBe(403);
    expect(await enable()).toMatchObject({ status: 200, body: { enabled: true } });
    const input = { ...prepare, requestId: randomUUID() };
    const preview = await publish(input);
    expect(preview).toMatchObject({ status: 201, body: { allowCopy: true } });
    expect(await publish(input)).toEqual(preview);
    expect((await publish({ ...input, days: 30 })).status).toBe(409);
    const activate = approve(preview.body);
    expect((await publish({ ...activate, hash: "a".repeat(64) })).status).toBe(409);
    const issued = await publish(activate);
    expect(issued).toMatchObject({ status: 201, body: { publicationId: preview.body.publicationId } });
    expect(await publish(activate)).toEqual(issued);
    const link = issued.body;
    const opened = await open(link);
    expect(opened.status).toBe(200);
    expect({ ...opened.body, hash: preview.body.hash }).toEqual(preview.body);
    expect(JSON.stringify(opened)).not.toContain(boardId);
    expect((await open({ ...link, key: "X".repeat(43) })).status).toBe(404);
    expect((await guest("POST", url(link, "check"), { key: link.key })).body).toEqual({ active: true });
    const other = await register();
    expect(
      (await other.api("POST", endpoint, { action: "policy", enabled: false, requestId: randomUUID() }))
        .status,
    ).toBe(404);
    const copy = {
      key: link.key,
      orgId: other.orgId,
      requestId: randomUUID(),
      stepId: opened.body.snapshot.tour.order[0],
    };
    expect((await guest("POST", url(link, "copies"), copy)).status).toBe(401);
    const copied = await other.api("POST", url(link, "copies"), copy);
    expect(copied).toMatchObject({ status: 201, body: { boardId: expect.any(String) } });
    expect(await other.api("POST", url(link, "copies"), copy)).toEqual(copied);
    const next = await publish(prepare);
    doc.getMap("widgets").set("frame", { ...doc.getMap("widgets").get("frame"), title: "internal" });
    expect((await publish(approve(next.body))).status).toBe(409);
    expect(await open(link)).toEqual(opened);
    const second = await publish(approve((await publish({ ...prepare, allowCopy: false })).body));
    expect(second.status).toBe(201);
    expect((await open(link)).status).toBe(404);
    expect(
      (await other.api("POST", url(second.body, "copies"), { ...copy, key: second.body.key })).status,
    ).toBe(403);
    const revoke = { action: "revoke", publicationId: second.body.publicationId, requestId: randomUUID() };
    expect((await publish(revoke)).status).toBe(200);
    expect((await publish(revoke)).status).toBe(200);
    expect((await open(second.body)).status).toBe(404);
    const audits = await store.pool.query(
      "select * from audit_events where board_id=$1 and action='board.publication.activate'",
      [boardId],
    );
    expect(audits.rows).toHaveLength(2);
    expect(JSON.stringify(audits.rows)).not.toContain(link.key);
  });
});

suite("release authorization and atomicity", () => {
  it("denies suspended sources, disabled sharing, expired and permanently disabled releases", async () => {
    const { publish, owner, enable, prepare, boardId } = await setup();
    await enable();
    const issue = async () => {
      const result = await publish(approve((await publish(prepare)).body));
      expect(result.status).toBe(201);
      expect((await open(result.body)).status).toBe(200);
      return result.body;
    };
    const sql = store.pool;
    const closed = async (link) => {
      expect((await open(link)).status).toBe(404);
      expect((await guest("POST", url(link, "check"), { key: link.key })).status).toBe(404);
    };
    const archived = await issue();
    await sql.query("update boards set archived_at=now() where id=$1", [boardId]);
    await sql.query("update boards set archived_at=null where id=$1", [boardId]);
    await closed(archived);

    const suspended = await issue();
    const pending = (await publish(prepare)).body;
    await sql.query("update orgs set suspended_at=now() where id=$1", [owner.orgId]);
    await closed(suspended);
    await sql.query("update orgs set suspended_at=null where id=$1", [owner.orgId]);
    await closed(suspended);
    expect((await publish(approve(pending))).status).toBe(409);

    const disabled = await issue();
    await sql.query("update org_policies set can_share=false where org_id=$1", [owner.orgId]);
    expect((await publish(prepare)).status).toBe(403);
    await sql.query("update org_policies set can_share=true where org_id=$1", [owner.orgId]);
    await closed(disabled);
    const link = await issue();
    await publish({ action: "policy", enabled: false });
    await enable();
    await closed(link);
    const next = await issue();
    expect((await open(next)).status).toBe(200);
    await sql.query("update tour_publications set expires_at=now() where publication_id=$1", [
      next.publicationId,
    ]);
    expect((await open(next)).status).toBe(404);
    const expired = await publish(prepare);
    await sql.query("update tour_publications set prepared_until=now() where publication_id=$1", [
      expired.body.publicationId,
    ]);
    expect((await publish(approve(expired.body))).status).toBe(409);
    await store.purgeExpiredPublications();
    expect((await sql.query("select * from tour_publications where board_id=$1", [boardId])).rows).toEqual(
      [],
    );
  });

  it("keeps the prior release when activation fails and preserves it after draft deletion", async () => {
    const { publish, owner, send, enable, prepare, endpoint } = await setup();
    await enable();
    const link = (await publish(approve((await publish(prepare)).body))).body;
    const preview = (await publish(prepare)).body;
    const spy = vi.spyOn(store, "recordAudit").mockRejectedValueOnce(new Error("audit down"));
    try {
      expect((await publish(approve(preview))).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect((await open(link)).status).toBe(200);
    const { tourId, revision } = prepare;
    expect((await send({ action: "delete", tourId, revision, requestId: randomUUID() })).status).toBe(200);
    expect((await publish(approve(preview))).status).toBe(409);
    const list = await owner.api("GET", endpoint);
    expect(list.body.publications).toMatchObject([
      { publicationId: link.publicationId, title: "Для новичка" },
    ]);
    expect((await open(link)).status).toBe(200);
  });
});

suite("management rights", () => {
  it("separates the organization switch from issuing a release and rechecks grants at activation", async () => {
    const { owner, enable, endpoint, path, prepare, publish, boardId } = await setup();
    const member = await register();
    const invite = await owner.api("POST", "/orgs/" + owner.orgId + "/invitations", { email: member.email });
    await member.api("POST", "/invitations/accept", {
      token: new URL(invite.body.url).searchParams.get("invite"),
    });
    const grant = (role) =>
      owner.api("POST", path + "/grants", {
        subjectType: "user",
        subjectId: member.userId,
        role,
      });
    const send = (input) => member.api("POST", endpoint, { requestId: randomUUID(), ...input });
    expect((await grant("coowner")).status).toBe(200);
    expect((await send({ action: "policy", enabled: true })).status).toBe(403);
    await enable();
    const preview = await send(prepare);
    expect(preview.status).toBe(201);
    expect((await publish(approve(preview.body))).status).toBe(409);
    expect((await grant("editor")).status).toBe(200);
    expect((await send(approve(preview.body))).status).toBe(403);
    const link = (await publish(approve((await publish(prepare)).body))).body;
    expect((await open(link)).status).toBe(200);
    await store.pool.query(
      `insert into operator_actions(kind,subject_type,subject_id,reason_internal,reason_public)
       values ('link_disable','board_link',$1,'test','test')`,
      [boardId],
    );
    expect((await open(link)).status).toBe(404);
    expect((await publish(prepare)).status).toBe(403);
    expect((await publish({ action: "revoke", publicationId: link.publicationId })).status).toBe(200);
  });

  it("rolls back a copy when its source is frozen before commit", async () => {
    const { publish, enable, prepare, boardId } = await setup();
    await enable();
    const link = (await publish(approve((await publish(prepare)).body))).body;
    const other = await register();
    const copy = { key: link.key, orgId: other.orgId, requestId: randomUUID() };
    const record = store.recordAudit.bind(store);
    const client = await store.pool.connect();
    const spy = vi.spyOn(store, "recordAudit").mockImplementationOnce(async (event) => {
      await record(event);
      await client.query("update boards set frozen_at=now() where id=$1", [boardId]);
    });
    try {
      expect((await other.api("POST", url(link, "copies"), copy)).status).toBe(404);
      expect(await store.activeRoomCount(other.orgId)).toBe(0);
    } finally {
      spy.mockRestore();
      client.release();
    }
  });
});

suite("frozen sources", () => {
  it.each(["room", "organization"])(
    "stops guest access but preserves revocation on frozen %s",
    async (source) => {
      const { owner, enable, endpoint, boardId, prepare, publish } = await setup();
      await enable();
      const link = (await publish(approve((await publish(prepare)).body))).body;
      expect((await open(link)).status).toBe(200);
      if (source === "room") {
        await store.pool.query("update boards set frozen_at=now() where id=$1", [boardId]);
      } else {
        await store.pool.query("update orgs set read_only_at=now() where id=$1", [owner.orgId]);
      }
      expect((await open(link)).status).toBe(404);
      expect((await guest("POST", url(link, "check"), { key: link.key })).status).toBe(404);
      const copy = { key: link.key, orgId: owner.orgId, requestId: randomUUID() };
      expect((await owner.api("POST", url(link, "copies"), copy)).status).toBe(404);
      expect((await owner.api("GET", endpoint)).body).toMatchObject({
        canShare: false,
        canSetPolicy: false,
        publications: [{ publicationId: link.publicationId }],
      });
      expect((await publish(prepare)).status).toBe(403);
      expect((await enable()).status).toBe(403);
      expect((await publish({ action: "revoke", publicationId: link.publicationId })).status).toBe(200);
      expect((await owner.api("GET", endpoint)).body.publications).toEqual([]);
    },
  );
});

suite("tour feedback over HTTP", () => {
  it("isolates equal names, tolerates disabled mail, closes across pools and purges the archive", async () => {
    const { owner, path, boardId, doc, publish, prepare, enable } = await setup();
    await enable();
    const preview = await publish({ ...prepare, allowFeedback: true });
    expect(preview.body.allowFeedback).toBe(true);
    const link = (await publish(approve(preview.body))).body;
    const { key, publicationId } = link;
    // Another listener and pool exercise the same public boundary without
    // sharing the application store, cache or a client cookie jar.
    const peer = (await testDatabaseStore("tour feedback peer")).store;
    const listener = createServer(async (request, response) => {
      try {
        const url = new URL(request.url, "http://localhost");
        const handled = await peer.withTenant(null, () => handleIam({ request, response, url, store: peer }));
        if (!handled) response.writeHead(404).end("{}");
      } catch {
        response.writeHead(500).end("{}");
      }
    });
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    try {
      const alice = client();
      const bob = client(() => `http://127.0.0.1:${listener.address().port}`);
      const command = (person, body) => person("POST", url(link, "feedback"), { key, ...body });
      const manage = (body) => owner.api("POST", path + "/feedback", body);
      const list = { action: "list" };
      expect((await command(bob, list)).status).toBe(401);
      const opened = await alice("POST", url(link, "open"), { key });
      expect(opened.body.allowFeedback).toBe(true);
      expect((await bob("POST", url(link, "open"), { key })).status).toBe(200);
      const stepId = opened.body.snapshot.tour.order[1];
      const ask = {
        action: "ask",
        stepId,
        name: "Елена",
        text: "Только для автора",
        requestId: randomUUID(),
      };
      expect((await command(alice, { ...ask, text: "www.рф" })).body.error).toBe("FEEDBACK_LINK");
      expect((await command(alice, { ...ask, name: "<b>Елена</b>" })).body.error).toBe("FEEDBACK_MARKUP");
      expect((await command(alice, { ...ask, stepId: randomUUID() })).status).toBe(404);
      const accepted = await command(alice, ask);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
      const { threadId } = accepted.body;
      expect(await command(alice, ask)).toEqual(accepted);
      expect((await command(alice, { ...ask, text: "other" })).status).toBe(409);
      expect((await command(bob, { ...ask, text: "Второй вопрос" })).status).toBe(201);
      const mine = await command(bob, list);
      expect(mine.body.threads).toHaveLength(1);
      expect(JSON.stringify(mine)).not.toContain(ask.text);
      expect(mine.body.mailEnabled).toBe(false);
      const contact = {
        action: "contact",
        threadId,
        requestId: randomUUID(),
        email: "someone@example.org",
        locale: "ru",
      };
      expect((await command(bob, contact)).status).toBe(404);
      expect((await command(alice, contact)).body.error).toBe("MAIL_DISABLED");
      const reply = { action: "reply", threadId, text: "Private answer", requestId: randomUUID() };
      expect((await command(bob, reply)).status).toBe(404);
      expect((await manage(list)).body.threads).toHaveLength(2);
      doc.getMap("widgets").delete("frame");
      const original = await manage({ action: "frame", threadId });
      expect(original.body.changed).toBe(true);
      expect(original.body.snapshot).toEqual(opened.body.snapshot);
      expect((await manage(reply)).status).toBe(200);
      expect((await manage(reply)).status).toBe(200);
      expect(JSON.stringify(await command(bob, list))).not.toContain(reply.text);
      expect((await command(alice, list)).body.threads[0]).toMatchObject({
        verified: false,
        stepNumber: 2,
        messages: [{ text: ask.text }, { text: reply.text, author: "team" }],
      });
      const report = { action: "report", threadId, requestId: randomUUID() };
      expect((await command(alice, report)).status).toBe(200);
      expect((await manage({ ...list, threadId })).body.threads[0].reported).toBe(true);
      expect((await manage({ action: "hide", threadId, requestId: randomUUID() })).status).toBe(200);
      expect((await command(alice, list)).body.threads).toEqual([]);
      expect((await manage({ action: "purge", publicationId, requestId: randomUUID() })).status).toBe(409);
      const before = Date.now();
      expect((await publish({ action: "revoke", publicationId })).status).toBe(200);
      const revoked = Date.now();
      expect((await command(bob, list)).status).toBe(404);
      const denied = Date.now();
      console.info("T3 local HTTP ms", { before, revoked, denied });
      expect((await command(alice, ask)).status).toBe(404);
      const archive = (await manage(list)).body.threads;
      expect(archive).toHaveLength(2);
      expect(
        archive.every((t) => t.closed && Math.abs(Date.parse(t.deleteAt) - revoked - 30 * 86400000) < 5000),
      ).toBe(true);
      expect((await manage({ action: "frame", threadId })).body.snapshot).toEqual(opened.body.snapshot);
      expect((await manage({ action: "purge", publicationId, requestId: randomUUID() })).status).toBe(200);
      expect((await manage(list)).body.threads).toEqual([]);
      expect((await manage({ action: "frame", threadId })).status).toBe(404);
      const { rows } = await store.pool.query(
        "select * from audit_events where board_id=$1 and action like 'board.feedback.%'",
        [boardId],
      );
      expect(rows.map((r) => r.action).sort()).toEqual(
        ["ask", "ask", "hide", "purge", "reply", "report"].map((a) => "board.feedback." + a),
      );
      for (const secret of [key, ask.text, ask.name, reply.text, contact.email])
        expect(JSON.stringify(rows)).not.toContain(secret);
    } finally {
      await new Promise((resolve) => listener.close(resolve));
      await peer.close();
    }
  });
});
