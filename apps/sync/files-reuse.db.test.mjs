/**
 * One picture in several rooms of an organisation (ADR-371, `spec/images.md` §3.1, §4.3).
 *
 * An organisation stores the same bytes once, and the row remembers its first room. These
 * cases hold both halves of the rule: sending the bytes opens the file in the room they were
 * sent to, and knowing an id opens nothing.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectBackupAssets } from "./backup-assets.mjs";
import { handleCommands } from "./commands-api.mjs";
import { createFilesApi } from "./files-api.mjs";
import { createFilesGc, FILES_GC_GRACE_MS } from "./files-gc.mjs";
import { createFileStore } from "./files-store.mjs";
import { accessForBoard, handleIam, linkUnlockToken, sessionFromRequest } from "./iam-api.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const opened = await testDatabaseStore("files reuse");
const store = opened?.store ?? null;
const suite = store ? describe : describe.skip;

const stamp = Date.now();
let server = null;
let base = "";
let files = null;
let directory = "";

const picture = (background, width = 600, height = 400) =>
  sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const PNG = await picture("#336699");
const OTHER = await picture("#993366", 300, 300);

async function resolveAccess(request, boardId) {
  const session = await sessionFromRequest(request, store);
  const resolved = await accessForBoard({
    store,
    boardId,
    userId: session?.user?.id ?? null,
    unlockToken: linkUnlockToken(request),
  });
  return resolved?.access?.allowed ? { session, resolved, board: resolved.facts.board } : null;
}

beforeAll(async () => {
  if (!store) return;
  directory = await mkdtemp(join(tmpdir(), "remo-files-reuse-"));
  files = await createFileStore({ REMO_FILES_DRIVER: "disk", REMO_FILES_DIR: directory });
  const getDocument = (boardId) => store.roomDocument(boardId);
  const filesApi = createFilesApi({
    store,
    files,
    getDocument,
    sessionFromRequest,
    accessForBoard,
    linkUnlockToken,
  });
  server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const handle = async () => {
      if (await filesApi.handleFilesRoutes({ request, response, url })) return;
      if (await handleIam({ request, response, url, store })) return;
      await handleCommands({
        request,
        response,
        url,
        store,
        getDocument,
        resolveAccess: (boardId) => resolveAccess(request, boardId),
      });
    };
    const board = /^\/boards\/([^/]+)/.exec(url.pathname);
    const orgId = board ? await store.boardOrg(decodeURIComponent(board[1])) : null;
    if (orgId) await store.withTenant(orgId, handle);
    else await handle();
  });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
  if (store) await store.close();
});

function client() {
  let cookie = "";
  return async (method, path, { json, form, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: json ? JSON.stringify(json) : form,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const type = response.headers.get("content-type") ?? "";
    const body = type.includes("application/json")
      ? await response.json()
      : Buffer.from(await response.arrayBuffer());
    return { status: response.status, body };
  };
}

async function account(tag) {
  const api = client();
  const registered = await api("POST", "/auth/register", {
    json: {
      email: `reuse-${tag}-${stamp}@example.com`,
      password: "correct horse battery",
      name: tag,
    },
  });
  expect(registered.status).toBe(201);
  return { api, orgId: registered.body.org.id, userId: registered.body.user.id };
}

async function room({ api, orgId }, title) {
  const created = await api("POST", `/orgs/${orgId}/boards`, { json: { title } });
  expect(created.status).toBe(201);
  return created.body.board.id;
}

function upload(api, boardId, { bytes = PNG, name = "photo.png", replace = null } = {}) {
  const form = new FormData();
  if (replace) form.append("replace", replace);
  form.append("file", new Blob([bytes], { type: "image/png" }), name);
  return api("POST", `/boards/${boardId}/files`, { form });
}

let commandNumber = 0;
function command(api, boardId, name, input, extra = {}) {
  commandNumber += 1;
  return api("POST", `/boards/${boardId}/commands`, {
    json: { command: name, input, ...extra },
    headers: { "Idempotency-Key": `reuse-${stamp}-${commandNumber}` },
  });
}

const imageInput = (fileId) => ({
  fileId,
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  naturalWidth: 600,
  naturalHeight: 400,
});

const read = async (api, fileId, boardId, variant = "w256") =>
  (await api("GET", `/files/${fileId}/${variant}?board=${boardId}`)).status;

async function shown(boardId) {
  const doc = await store.roomDocument(boardId);
  return [...doc.getMap("widgets").values()].filter((widget) => widget.type === "image");
}

/** The projection is written on a timer; a test asks for the pass explicitly. */
const project = (boardId) => store.refreshProjection(store.rooms.get(boardId));

suite("the same picture in another room (ADR-371)", () => {
  it("creates the picture, shows it at once and stores the bytes once", async () => {
    const owner = await account("second-room");
    const first = await room(owner, "First");
    const second = await room(owner, "Second");

    const one = await upload(owner.api, first);
    const used = await store.withTenant(owner.orgId, () => store.storedBytesForOrg(owner.orgId));
    const two = await upload(owner.api, second);
    expect([one.status, two.status]).toEqual([201, 201]);
    const fileId = two.body.file.id;
    expect(fileId).toBe(one.body.file.id);
    expect(await shown(second)).toMatchObject([{ id: two.body.objectId, fileId }]);

    // Before the projection: a browser that got 404 here would show "unavailable" for 30 s.
    await store.withTenant(owner.orgId, () =>
      store.enableBoardLink({ boardId: second, createdBy: owner.userId }),
    );
    const guest = client();
    expect(await read(owner.api, fileId, second)).toBe(200);
    expect(await read(owner.api, fileId, second, "original")).toBe(200);
    expect(await read(guest, fileId, second)).toBe(200);
    expect(await read(guest, fileId, second, "original")).toBe(404);
    expect(await read(guest, fileId, first)).toBe(404);
    await project(second);
    expect(await read(guest, fileId, second)).toBe(200);

    expect(
      await store.withTenant(owner.orgId, () => store.storedBytesForOrg(owner.orgId)),
    ).toBe(used);
  });

  it("replaces a picture with one another room already has", async () => {
    const owner = await account("replace");
    const first = await room(owner, "First");
    const second = await room(owner, "Second");
    const source = await upload(owner.api, first);
    const own = await upload(owner.api, second, { bytes: OTHER });

    const replaced = await upload(owner.api, second, { replace: own.body.objectId });
    expect(replaced.status).toBe(201);
    expect(await shown(second)).toMatchObject([
      { id: own.body.objectId, fileId: source.body.file.id, naturalWidth: 600 },
    ]);
    expect(await read(owner.api, source.body.file.id, second)).toBe(200);
  });

  it("opens a colleague's file by its bytes only, and only where they were sent", async () => {
    const owner = await account("closed-room");
    const colleague = await account("colleague");
    const closed = await room(owner, "Closed");
    const shared = await room(owner, "Shared");
    await store.pool.query(
      `insert into org_memberships (org_id, user_id, relation, state)
       values ($1, $2, 'member', 'active')`,
      [owner.orgId, colleague.userId],
    );
    await store.pool.query(
      `insert into board_grants (board_id, subject_type, subject_id, role, granted_by, org_id)
       values ($1, 'user', $2, 'editor', $3, $4)`,
      [shared, colleague.userId, owner.userId, owner.orgId],
    );
    const fileId = (await upload(owner.api, closed)).body.file.id;
    const own = await upload(colleague.api, shared, { bytes: OTHER });
    expect(own.status).toBe(201);

    // The id alone, with every field a caller might invent to pass for the upload route.
    const forged = { uploadedFileId: fileId };
    const attempts = [
      command(colleague.api, shared, "board.image.create", imageInput(fileId)),
      command(colleague.api, shared, "board.image.create", { ...imageInput(fileId), ...forged }, forged),
      command(colleague.api, shared, "board.image.replace", { widgetId: own.body.objectId, fileId, ...forged }, forged),
    ];
    for (const attempt of await Promise.all(attempts)) {
      expect(attempt).toMatchObject({ status: 404, body: { error: "FILE_NOT_FOUND" } });
    }
    expect(await read(colleague.api, fileId, shared)).toBe(404);
    expect(await read(colleague.api, fileId, closed)).toBe(404);

    // An upload that fails after the bytes were stored leaves no right behind.
    const failed = await upload(colleague.api, shared, { replace: "no-such-object" });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await read(colleague.api, fileId, shared)).toBe(404);
    expect((await command(colleague.api, shared, "board.image.create", imageInput(fileId))).status)
      .toBe(404);

    expect((await upload(colleague.api, shared)).body.file.id).toBe(fileId);
    expect(await read(colleague.api, fileId, shared)).toBe(200);
    expect(await read(colleague.api, fileId, closed)).toBe(404);
    expect((await upload(colleague.api, closed)).status).toBe(404);
  });

  it("keeps organisations apart: the same bytes are another file", async () => {
    const owner = await account("org-a");
    const stranger = await account("org-b");
    const fileId = (await upload(owner.api, await room(owner, "Ours"))).body.file.id;
    const theirs = await room(stranger, "Theirs");

    const uploaded = await upload(stranger.api, theirs);
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.file.id).not.toBe(fileId);
    const named = await command(stranger.api, theirs, "board.image.create", imageInput(fileId));
    expect(named).toMatchObject({ status: 404, body: { error: "FILE_NOT_FOUND" } });
    expect(await read(stranger.api, fileId, theirs)).toBe(404);
  });

  it("outlives the first room, in the collector, a copy of the room and a backup", async () => {
    const owner = await account("first-gone");
    const first = await room(owner, "First");
    const second = await room(owner, "Second");
    const fileId = (await upload(owner.api, first)).body.file.id;
    await project(first);

    // The file waits for the collector when it is uploaded again: the wait starts over.
    const expired = new Date(Date.now() - FILES_GC_GRACE_MS - 24 * 3600_000);
    await store.pool.query("update files set unreferenced_since = $2 where id = $1", [fileId, expired]);
    await store.pool.query("delete from widgets where board_id = $1", [first]);
    expect((await upload(owner.api, second)).status).toBe(201);
    const gc = createFilesGc({ store, fileStore: files, log: { log() {}, error() {} } });
    await gc.runOnce();
    expect(await read(owner.api, fileId, second)).toBe(200);

    await project(second);
    await store.pool.query("delete from boards where id = $1", [first]);
    await store.pool.query("update files set unreferenced_since = $2 where id = $1", [fileId, expired]);
    await gc.runOnce();
    const { rows } = await store.pool.query(
      "select status, board_id, unreferenced_since from files where id = $1",
      [fileId],
    );
    expect(rows).toEqual([{ status: "ready", board_id: null, unreferenced_since: null }]);
    expect(await read(owner.api, fileId, second)).toBe(200);

    // A file whose first room is gone can still be uploaded into a third one.
    const third = await room(owner, "Third");
    expect((await upload(owner.api, third)).status).toBe(201);

    const copy = `reuse-copy-${stamp}`;
    await store.withTenant(owner.orgId, async () => {
      await store.duplicateBoard({
        sourceId: second,
        newId: copy,
        title: "Copy",
        ownerId: owner.userId,
      });
      const widgets = Object.fromEntries((await shown(second)).map((widget) => [widget.id, widget]));
      const assets = await collectBackupAssets({ store, files, orgId: owner.orgId, widgets });
      expect(assets.map((asset) => asset.fileId)).toEqual([fileId]);
      expect(Buffer.from(assets[0].data, "base64").equals(PNG)).toBe(true);
    });
    expect(await read(owner.api, fileId, copy)).toBe(200);
  });
});
