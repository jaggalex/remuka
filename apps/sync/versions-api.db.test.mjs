/**
 * Room versions against a real database (ADR-333).
 *
 * What this suite proves that a pure test cannot: the room flag and each role's
 * capability decide list/save/delete/duplicate/export, a public link is never a source,
 * a snapshot round-trips as Yjs bytes, a copy carries grants but not the link, and a
 * retry with the same Idempotency-Key returns the room the first call created.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { handleIam } from "./iam-api.mjs";
import { testDatabaseStore } from "./test-db.mjs";
import { Y } from "./y.mjs";

const database = await testDatabaseStore("room versions");
const store = database?.store ?? null;
const reachable = store !== null;
const suite = reachable ? describe : describe.skip;

let server = null;
let base = "";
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

/** A cookie jar per "browser". Binary responses expose `bytes` as well as JSON `body`. */
function client() {
  let cookie = "";
  return async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders, ...(cookie ? { Cookie: cookie } : {}) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const bytes = Buffer.from(await response.arrayBuffer());
    const type = response.headers.get("content-type") ?? "";
    let parsed = null;
    if (type.includes("application/json") && bytes.length) {
      parsed = JSON.parse(bytes.toString("utf8"));
    }
    return { status: response.status, body: parsed, headers: response.headers, bytes };
  };
}

const password = "correct horse battery";
const email = (tag) => `versions-${tag}-${stamp}@example.com`;
const name = (tag) => `Versions ${tag}`;

async function register(tag) {
  const api = client();
  const res = await api("POST", "/auth/register", {
    email: email(tag),
    password,
    name: name(tag),
  });
  expect(res.status).toBe(201);
  return { api, id: res.body.user.id, orgId: res.body.org.id, email: email(tag), name: name(tag) };
}

async function addMember(owner, orgId, tag) {
  const person = await register(tag);
  const invite = await owner.api("POST", `/orgs/${orgId}/invitations`, { email: person.email });
  await person.api("POST", "/invitations/accept", {
    token: new URL(invite.body.url).searchParams.get("invite"),
  });
  return person;
}

/** A guest is invited to the room, not to the organisation (ADR-161). */
async function addGuest(owner, boardId, tag) {
  const person = await register(tag);
  const invite = await owner.api("POST", `/boards/${boardId}/invitations`, {
    email: person.email,
    role: "editor",
  });
  await person.api("POST", "/invitations/accept", {
    token: new URL(invite.body.url).searchParams.get("invite"),
  });
  return person;
}

async function createBoard(owner, orgId, title) {
  const res = await owner.api("POST", `/orgs/${orgId}/boards`, { title });
  expect(res.status).toBe(201);
  return res.body.board.id;
}

async function grant(owner, boardId, subjectId, role) {
  const res = await owner.api("POST", `/boards/${boardId}/grants`, {
    subjectType: "user",
    subjectId,
    role,
  });
  expect(res.status).toBe(200);
}

async function enableVersions(owner, boardId, enabled = true) {
  const res = await owner.api("PATCH", `/boards/${boardId}/versions-settings`, { enabled });
  expect(res.status).toBe(200);
  expect(res.body.enabled).toBe(enabled);
}

/** Put a document with frames (and one image) into the live room, then persist it. */
async function seedRoom(boardId, { frames = 1, fileId = null } = {}) {
  const doc = await store.roomDocument(boardId);
  doc.getMap("meta").set("title", `Room ${boardId}`);
  const widgets = doc.getMap("widgets");
  for (let index = 0; index < frames; index += 1) {
    widgets.set(`frame-${index}`, {
      id: `frame-${index}`,
      type: "frame",
      x: index * 20,
      y: 0,
      width: 200,
      height: 150,
      title: `Frame ${index}`,
    });
  }
  if (fileId) {
    widgets.set(`image-${fileId}`, {
      id: `image-${fileId}`,
      type: "image",
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      fileId,
    });
  }
  await store.flushRoom(boardId);
}

async function saveVersion(api, boardId, versionName) {
  const res = await api("POST", `/boards/${boardId}/versions`, { name: versionName });
  expect(res.status).toBe(201);
  return res.body.version;
}

suite("room versions (ADR-333)", () => {
  it("saves, lists, opens and streams a snapshot, then keeps reading it when the flag is off", async () => {
    const owner = await register("owner");
    const boardId = await createBoard(owner, owner.orgId, "Versioned room");
    await enableVersions(owner, boardId);
    const fileId = randomUUID();
    await seedRoom(boardId, { frames: 2, fileId });

    const access = await owner.api("GET", `/boards/${boardId}/access`);
    expect(access.body.board.versionsEnabled).toBe(true);
    expect(access.body.board.versionOrigin).toBeNull();

    const saved = await saveVersion(owner.api, boardId, "Согласовали MVP");
    expect(saved).toMatchObject({
      name: "Согласовали MVP",
      authorName: owner.name,
      frameCount: 2,
    });
    expect(saved.createdBy).toBeUndefined();
    expect(new Date(saved.createdAt).toString()).not.toBe("Invalid Date");

    const list = await owner.api("GET", `/boards/${boardId}/versions`);
    expect(list.status).toBe(200);
    expect(list.body.enabled).toBe(true);
    expect(list.body.canSave).toBe(true);
    expect(list.body.canCreateRoom).toBe(true);
    expect(list.body.versions.map((version) => version.id)).toEqual([saved.id]);

    const metadata = await owner.api("GET", `/boards/${boardId}/versions/${saved.id}`);
    expect(metadata.status).toBe(200);
    expect(metadata.body.version).toMatchObject({ id: saved.id, frameCount: 2 });

    const state = await owner.api("GET", `/boards/${boardId}/versions/${saved.id}/state`);
    expect(state.status).toBe(200);
    expect(state.headers.get("content-type")).toBe("application/octet-stream");
    expect(state.headers.get("cache-control")).toBe("no-store");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(state.bytes));
    expect(doc.getMap("widgets").size).toBe(3);
    expect(doc.getMap("meta").get("title")).toBe(`Room ${boardId}`);
    doc.destroy();

    // The flag only controls saving new versions; the archive stays readable.
    await enableVersions(owner, boardId, false);
    const after = await owner.api("GET", `/boards/${boardId}/versions`);
    expect(after.body.enabled).toBe(false);
    expect(after.body.canSave).toBe(false);
    expect(after.body.versions).toHaveLength(1);
    expect(
      (await owner.api("POST", `/boards/${boardId}/versions`, { name: "nope" })).body.error,
    ).toBe("VERSIONS_DISABLED");

    // Saving needs `board.edit` even when the flag is on.
    const viewer = await addMember(owner, owner.orgId, "owner-viewer");
    await grant(owner, boardId, viewer.id, "viewer");
    await enableVersions(owner, boardId, true);
    const refused = await viewer.api("POST", `/boards/${boardId}/versions`, { name: "viewer" });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("FORBIDDEN");
  });

  it("applies the documented rights to every role and the public link", async () => {
    const owner = await register("matrix-owner");
    const boardId = await createBoard(owner, owner.orgId, "Rights matrix");
    const coowner = await addMember(owner, owner.orgId, "matrix-coowner");
    const editor = await addMember(owner, owner.orgId, "matrix-editor");
    const commenter = await addMember(owner, owner.orgId, "matrix-commenter");
    const viewer = await addMember(owner, owner.orgId, "matrix-viewer");
    const guest = await addGuest(owner, boardId, "matrix-guest");
    await grant(owner, boardId, coowner.id, "coowner");
    await grant(owner, boardId, editor.id, "editor");
    await grant(owner, boardId, commenter.id, "commenter");
    await grant(owner, boardId, viewer.id, "viewer");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 1 });

    const canSave = [
      ["owner", owner, true],
      ["coowner", coowner, true],
      ["editor", editor, true],
      ["commenter", commenter, false],
      ["viewer", viewer, false],
      ["guest", guest, true],
    ];
    for (const [role, person, allowed] of canSave) {
      const list = await person.api("GET", `/boards/${boardId}/versions`);
      expect(list.status, role).toBe(200);
      expect(list.body.canSave, role).toBe(allowed);
      expect(list.body.canCreateRoom, role).toBe(role === "owner" || role === "coowner");
      const saved = await person.api("POST", `/boards/${boardId}/versions`, { name: role });
      expect(saved.status, role).toBe(allowed ? 201 : 403);
      if (!allowed) expect(saved.body.error, role).toBe("FORBIDDEN");
    }

    const canManage = [
      ["owner", owner, true],
      ["coowner", coowner, true],
      ["editor", editor, false],
      ["commenter", commenter, false],
      ["viewer", viewer, false],
      ["guest", guest, false],
    ];
    for (const [role, person, allowed] of canManage) {
      const res = await person.api("PATCH", `/boards/${boardId}/versions-settings`, {
        enabled: true,
      });
      expect(res.status, role).toBe(allowed ? 200 : 403);
    }

    // A name is required and capped at 80 characters.
    expect((await owner.api("POST", `/boards/${boardId}/versions`, { name: "  " })).status).toBe(422);
    expect(
      (await owner.api("POST", `/boards/${boardId}/versions`, { name: "x".repeat(81) })).status,
    ).toBe(422);

    const versions = (await owner.api("GET", `/boards/${boardId}/versions`)).body.versions;
    const versionId = versions[0].id;
    for (const [role, person, allowed] of canManage) {
      const res = await person.api("POST", `/boards/${boardId}/versions/${versionId}/duplicate`, {
        name: `copy ${role}`,
      }, { "Idempotency-Key": `${role}-${stamp}` });
      expect(res.status, role).toBe(allowed ? 201 : 403);
    }
  });

  it("deletes a version only for its author, and only while that person has access", async () => {
    const owner = await register("delete-owner");
    const boardId = await createBoard(owner, owner.orgId, "Delete versions");
    const editor = await addMember(owner, owner.orgId, "delete-editor");
    await grant(owner, boardId, editor.id, "editor");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 1 });

    const own = await saveVersion(editor.api, boardId, "Editor's version");
    expect((await owner.api("DELETE", `/boards/${boardId}/versions/${own.id}`)).status).toBe(403);
    expect((await editor.api("DELETE", `/boards/${boardId}/versions/${own.id}`)).status).toBe(200);
    expect((await editor.api("DELETE", `/boards/${boardId}/versions/${own.id}`)).status).toBe(404);

    const owners = await saveVersion(owner.api, boardId, "Owner's version");
    expect((await editor.api("DELETE", `/boards/${boardId}/versions/${owners.id}`)).status).toBe(403);
    expect((await owner.api("DELETE", `/boards/${boardId}/versions/${owners.id}`)).status).toBe(200);
  });

  it("creates a room from a version, copies grants but not the link, and is idempotent", async () => {
    const owner = await register("copy-owner");
    const boardId = await createBoard(owner, owner.orgId, "Source room");
    const coowner = await addMember(owner, owner.orgId, "copy-coowner");
    const editor = await addMember(owner, owner.orgId, "copy-editor");
    await grant(owner, boardId, coowner.id, "coowner");
    await grant(owner, boardId, editor.id, "editor");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 2, fileId: randomUUID() });
    await owner.api("PUT", `/boards/${boardId}/link`, { enabled: true });
    const version = await saveVersion(owner.api, boardId, "Согласовали MVP");

    const key = `copy-${stamp}`;
    const first = await coowner.api(
      "POST",
      `/boards/${boardId}/versions/${version.id}/duplicate`,
      { name: "Карта продукта — Согласовали MVP" },
      { "Idempotency-Key": key },
    );
    expect(first.status).toBe(201);
    const newId = first.body.board.id;
    expect(first.body.board.title).toBe("Карта продукта — Согласовали MVP");

    const newBoard = await store.getIamBoard(newId);
    expect(newBoard.owner_id).toBe(coowner.id);
    expect(newBoard.versions_enabled).toBe(false);
    expect(newBoard.version_origin).toMatchObject({
      versionId: version.id,
      versionName: "Согласовали MVP",
    });
    expect(new Date(newBoard.version_origin.savedAt).toString()).not.toBe("Invalid Date");
    // The link is a property of the source room and is never copied.
    expect(await store.getBoardLink(newId)).toBeNull();

    const copiedState = await store.readBoardState(newId);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(copiedState));
    expect(doc.getMap("meta").get("title")).toBe("Карта продукта — Согласовали MVP");
    expect(doc.getMap("widgets").size).toBe(3);
    doc.destroy();
    // The projection is written from the snapshot, so the read API sees it at once.
    expect((await store.getBoard(newId)).widgets).toBe(3);

    // The source room is untouched.
    const source = await store.getIamBoard(boardId);
    expect(source.title).toBe("Source room");

    // Grants are copied: the editor still opens the new room as an editor.
    const editorAccess = await editor.api("GET", `/boards/${newId}/access`);
    expect(editorAccess.status).toBe(200);
    expect(editorAccess.body.access).toMatchObject({ allowed: true, role: "editor" });

    // The access route carries the origin label for the new room.
    const copyAccess = await coowner.api("GET", `/boards/${newId}/access`);
    expect(copyAccess.body.board.versionsEnabled).toBe(false);
    expect(copyAccess.body.board.versionOrigin.versionId).toBe(version.id);

    // Same key -> same room; a new key -> a second room.
    const retry = await coowner.api(
      "POST",
      `/boards/${boardId}/versions/${version.id}/duplicate`,
      { name: "retry name" },
      { "Idempotency-Key": key },
    );
    expect(retry.status).toBe(201);
    expect(retry.body.board.id).toBe(newId);
    const other = await coowner.api(
      "POST",
      `/boards/${boardId}/versions/${version.id}/duplicate`,
      { name: "another room" },
      { "Idempotency-Key": `${key}-2` },
    );
    expect(other.status).toBe(201);
    expect(other.body.board.id).not.toBe(newId);

    // A missing key cannot silently create a second room.
    const noKey = await coowner.api(
      "POST",
      `/boards/${boardId}/versions/${version.id}/duplicate`,
      { name: "no key" },
    );
    expect(noKey.status).toBe(422);
    expect(noKey.body.error).toBe("BAD_INPUT");
  });

  it("never lets a public link read, export or copy versions, even when signed in", async () => {
    const owner = await register("link-owner");
    const boardId = await createBoard(owner, owner.orgId, "Linked version room");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 1 });
    const version = await saveVersion(owner.api, boardId, "Public link check");
    await owner.api("PUT", `/boards/${boardId}/link`, { enabled: true });

    const anonymous = client();
    expect((await anonymous("GET", `/boards/${boardId}/versions`)).status).toBe(401);

    const outsider = await register("link-outsider");
    expect((await outsider.api("GET", `/boards/${boardId}/versions`)).status).toBe(404);
    expect(
      (await outsider.api("POST", `/boards/${boardId}/versions/${version.id}/export`, {
        format: "png",
        scope: "board",
      })).status,
    ).toBe(404);
    expect(
      (await outsider.api("POST", `/boards/${boardId}/versions/${version.id}/duplicate`, {
        name: "stolen",
      }, { "Idempotency-Key": `stolen-${stamp}` })).status,
    ).toBe(404);
  });

  it("exports a snapshot through the normal job registry and applies the PDF tariff", async () => {
    const owner = await register("export-owner");
    const boardId = await createBoard(owner, owner.orgId, "Export versions");
    const editor = await addMember(owner, owner.orgId, "export-editor");
    const viewer = await addMember(owner, owner.orgId, "export-viewer");
    await grant(owner, boardId, editor.id, "editor");
    await grant(owner, boardId, viewer.id, "viewer");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 1 });
    const version = await saveVersion(owner.api, boardId, "Export me");

    const png = await viewer.api("POST", `/boards/${boardId}/versions/${version.id}/export`, {
      format: "png",
      scope: "board",
    });
    expect(png.status).toBe(201);
    expect(png.body.job.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      (await editor.api("POST", `/boards/${boardId}/versions/${version.id}/export`, {
        format: "pdf",
        scope: "board",
      })).status,
    ).toBe(201);

    const previousBilling = process.env.REMO_BILLING;
    process.env.REMO_BILLING = "on";
    try {
      const paid = await viewer.api("POST", `/boards/${boardId}/versions/${version.id}/export`, {
        format: "pdf",
        scope: "board",
      });
      expect(paid.status).toBe(402);
      expect(paid.body.error).toBe("PLAN_FEATURE");
      expect(paid.body.feature).toBe("export.pdf");
    } finally {
      if (previousBilling === undefined) delete process.env.REMO_BILLING;
      else process.env.REMO_BILLING = previousBilling;
    }

    expect(
      (await viewer.api("POST", `/boards/${boardId}/versions/${version.id}/export`, {
        format: "webp",
        scope: "board",
      })).status,
    ).toBe(422);

    const { rows } = await store.pool.query(
      `select action, after from audit_events
        where board_id = $1 and action = 'export.requested' and after->>'versionId' = $2`,
      [boardId, version.id],
    );
    expect(rows.some((row) => row.after.format === "png")).toBe(true);
  });

  it("audits and emits the four version events without names or content", async () => {
    const owner = await register("event-owner");
    const boardId = await createBoard(owner, owner.orgId, "Event room");
    await enableVersions(owner, boardId);
    await seedRoom(boardId, { frames: 1 });
    const saved = await saveVersion(owner.api, boardId, "Event version");
    const duplicate = await owner.api(
      "POST",
      `/boards/${boardId}/versions/${saved.id}/duplicate`,
      { name: "Event copy" },
      { "Idempotency-Key": `event-${stamp}` },
    );
    expect(duplicate.status).toBe(201);
    await owner.api("DELETE", `/boards/${boardId}/versions/${saved.id}`);

    const { rows: audit } = await store.pool.query(
      `select action, subject, after, board_id from audit_events
        where org_id = $1 and (action like 'version.%' or action = 'room.versionsToggled')
        order by at`,
      [owner.orgId],
    );
    const actions = new Set(audit.map((row) => row.action));
    expect(actions).toContain("room.versionsToggled");
    expect(actions).toContain("version.saved");
    expect(actions).toContain("version.roomCreated");
    expect(actions).toContain("version.deleted");
    for (const row of audit) {
      const payload = JSON.stringify(row.after ?? {});
      expect(payload).not.toContain("Event version");
      expect(payload).not.toContain("Event copy");
      expect(payload).not.toContain("Event room");
    }
    expect(audit.find((row) => row.action === "version.roomCreated").board_id).toBe(
      duplicate.body.board.id,
    );

    const { rows: events } = await store.pool.query(
      `select type, subject, payload from event_outbox
        where org_id = $1 and (type like 'version.%' or type = 'room.versionsToggled')`,
      [owner.orgId],
    );
    expect(new Set(events.map((row) => row.type))).toEqual(
      new Set(["room.versionsToggled", "version.saved", "version.roomCreated", "version.deleted"]),
    );
    for (const event of events) {
      expect(JSON.stringify(event.payload ?? {})).not.toContain("Event ");
    }
  });
});
