/**
 * A public-link guest and the people in the room, on the wire (ADR-362).
 *
 * The clients here are real sockets with real awareness objects: what is asserted is the
 * bytes a guest receives, not what the interface would draw from them.
 */
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { attachWebSocket } from "./sync-websocket.mjs";
import { createConnections } from "./sync-connections.mjs";
import { awarenessProtocol, websocketUtils, Y } from "./y.mjs";

const ROOM = "test-guest-awareness";
const READ = ["board.read"];
const EDIT = ["board.read", "board.edit", "board.facilitate"];

/** Mutable: a test can take an invitation back while the sockets are open. */
let grants;
let server;
let wss;
let connections;
let refused;
let people;

beforeEach(async () => {
  refused = 0;
  people = [];
  grants = {
    owner: { allowed: true, role: "owner", capabilities: EDIT, sources: ["owner"] },
    // The link is on, so an invited person has it among the sources as well (UX-130).
    editor: { allowed: true, role: "editor", capabilities: EDIT, sources: ["grant:user", "link"] },
    viewer: { allowed: true, role: "viewer", capabilities: READ, sources: ["grant:user", "link"] },
    guest: { allowed: true, role: "viewer", capabilities: READ, sources: ["link"] },
  };
  websocketUtils.setPersistence({ bindState() {}, writeState: async () => {} });
  const store = { getIamBoard: async (id) => ({ id, owner_id: "owner" }) };
  const accessForBoard = async ({ userId }) => ({ access: grants[userId ?? "guest"] });
  connections = createConnections({ store, accessForBoard });
  server = createServer();
  ({ wss } = attachWebSocket({
    server,
    store,
    metrics: { inc: (name) => { if (name === "remo_ws_readonly_write_attempt") refused += 1; } },
    sessionFromRequest: async (request) => {
      const id = request.headers["x-user"];
      return id ? { user: { id, name: id, handle: `${id}-handle` }, sessionId: id, tokenHash: null } : null;
    },
    accessForBoard,
    linkUnlockToken: () => null,
    connections,
    saveAcks: { queueSaveAck() {}, dropSocket() {} },
  }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const person of people) await person.leave();
  connections.stopSweep();
  websocketUtils.setPersistence(null);
  websocketUtils.docs.get(ROOM)?.destroy();
  websocketUtils.docs.delete(ROOM);
  await new Promise((resolve) => wss.close(resolve));
  await new Promise((resolve) => server.close(resolve));
});

const frameOf = (update) => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
};

/** The awareness half of y-websocket's client, with a record of every byte received. */
async function join(account, name, { doc = new Y.Doc(), key = `key-${name}` } = {}) {
  const awareness = new awarenessProtocol.Awareness(doc);
  const user = { name, handle: `${name}-handle`, color: "#123456", accountId: account, sessionKey: key, joinedAt: 1 };
  awareness.setLocalState({ user, cursor: { x: 11, y: 22 }, camera: { x: 1, y: 2, zoom: 1 } });
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/${ROOM}`, {
    headers: account ? { "x-user": account } : {},
  });
  const person = { awareness, socket, doc, wire: "", closed: null };
  socket.on("message", (data) => {
    const decoder = decoding.createDecoder(new Uint8Array(data));
    if (decoding.readVarUint(decoder) !== 1) return;
    person.wire += Buffer.from(data).toString("utf8");
    awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), socket);
  });
  socket.on("close", (code) => { person.closed = code; });
  // Like the real client, repeat whatever changed, foreign entries included.
  awareness.on("update", ({ added, updated, removed }) => {
    if (socket.readyState !== 1) return;
    socket.send(frameOf(awarenessProtocol.encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed])));
  });
  person.set = (field, value) => awareness.setLocalStateField(field, value);
  person.others = () => [...awareness.getStates()]
    .filter(([id]) => id !== awareness.clientID).map(([, state]) => state);
  person.peer = (peerName) => person.others().find((state) => state.user?.name === peerName);
  person.leave = async () => {
    awareness.destroy();
    if (socket.readyState < 2) await new Promise((resolve) => { socket.on("close", resolve); socket.close(); });
  };
  await new Promise((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); });
  socket.send(frameOf(awarenessProtocol.encodeAwarenessUpdate(awareness, [awareness.clientID])));
  people.push(person);
  await wait(40);
  return person;
}

const invite = (person, name, at = Date.now()) =>
  person.set("invite", { from: `key-${name}`, name, at });

it("sends a guest nobody while nobody has called them", async () => {
  const owner = await join("owner", "Olga");
  const editor = await join("editor", "Egor");
  const guest = await join(null, "Gleb");
  owner.set("cursor", { x: 5, y: 5 });
  editor.set("reaction", { emoji: "x", at: 1 });
  await wait(40);

  expect(guest.others()).toEqual([]);
  expect(guest.wire).not.toMatch(/Olga|Egor|"cursor":\{"x":5/);
  // The invited editor stays a participant while the link is on, and members see the guest.
  expect(editor.peer("Olga")).toMatchObject({ cursor: { x: 5, y: 5 } });
  expect(owner.peer("Gleb")).toBeDefined();
});

it("gives the guest the invitation, then the view of the host only after they accept", async () => {
  const owner = await join("owner", "Olga");
  const editor = await join("editor", "Egor");
  const guest = await join(null, "Gleb");
  const second = await join(null, "Gala");
  const at = Date.now();
  invite(owner, "Olga", at);
  owner.set("camera", { x: 100, y: 200, zoom: 2 });
  await wait(40);

  const offer = { user: { name: "Olga", sessionKey: "key-Olga" }, invite: { from: "key-Olga", name: "Olga", at } };
  expect(guest.others()).toEqual([offer]);
  expect(second.others()).toEqual([offer]);
  expect(editor.peer("Olga").invite.at).toBe(at);

  guest.set("followTo", "key-Olga");
  await wait(40);
  expect(guest.others()).toEqual([{ ...offer, camera: { x: 100, y: 200, zoom: 2 } }]);
  owner.set("camera", { x: 7, y: 8, zoom: 0.5 });
  await wait(40);
  expect(guest.peer("Olga").camera).toEqual({ x: 7, y: 8, zoom: 0.5 });
  // The other guest has not answered: no view for them.
  expect(second.peer("Olga").camera).toBeUndefined();
  for (const wire of [guest.wire, second.wire]) {
    expect(wire).not.toMatch(/Egor|Olga-handle|"accountId":"/);
  }
  expect(guest.wire).not.toContain("Gala");
  expect(second.wire).not.toMatch(/Gleb|"x":100/);
  // The host sees who follows, as before.
  expect(owner.peer("Gleb").followTo).toBe("key-Olga");
});

it("tells a following guest that the host stopped, and shows the view no more", async () => {
  const owner = await join("owner", "Olga");
  const guest = await join(null, "Gleb");
  invite(owner, "Olga");
  await wait(20);
  guest.set("followTo", "key-Olga");
  await wait(40);
  const stop = Date.now() + 1;
  owner.set("stopFollowersAt", stop);
  owner.set("camera", { x: 900, y: 900, zoom: 1 });
  await wait(40);
  expect(guest.others()).toEqual([{ user: { name: "Olga", sessionKey: "key-Olga" }, stopFollowersAt: stop }]);
  // The key as well as the number: a timestamp on the wire can hold the same digits.
  expect(guest.wire).not.toContain('"x":900');

  guest.set("followTo", null);
  await wait(40);
  expect(guest.others()).toEqual([]);
  // The key alone opens nothing once the host has stopped.
  guest.set("followTo", "key-Olga");
  await wait(40);
  expect(guest.others()[0]?.camera).toBeUndefined();
});

it("lets an invitation expire for a guest who did not answer and for one who came later", async () => {
  const owner = await join("owner", "Olga");
  const early = await join(null, "Gleb");
  invite(owner, "Olga");
  await wait(40);
  const inTime = await join(null, "Gala");
  expect(inTime.others()).toHaveLength(1);

  const real = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => real + 31_000);
  owner.set("cursor", { x: 1, y: 1 });
  const late = await join(null, "Gera");
  expect(early.others()).toEqual([]);
  expect(late.others()).toEqual([]);
  // The question stays on the screen: a late «Follow» still works for whoever was asked.
  early.set("followTo", "key-Olga");
  await wait(40);
  expect(early.peer("Olga").camera).toEqual({ x: 1, y: 2, zoom: 1 });
  vi.restoreAllMocks();
});

it("keeps a guest with a host who reloaded, and removes one who left", async () => {
  const owner = await join("owner", "Olga");
  const guest = await join(null, "Gleb");
  invite(owner, "Olga");
  await wait(20);
  guest.set("followTo", "key-Olga");
  await wait(40);
  await owner.leave();
  await wait(40);
  expect(guest.others()).toEqual([]);

  const back = await join("owner", "Olga");
  back.set("camera", { x: 3, y: 4, zoom: 1 });
  await wait(40);
  expect(guest.peer("Olga").camera).toEqual({ x: 3, y: 4, zoom: 1 });
});

it("shows both hosts when two people call, and the view of the chosen one", async () => {
  const owner = await join("owner", "Olga");
  const editor = await join("editor", "Egor");
  const guest = await join(null, "Gleb");
  invite(owner, "Olga");
  invite(editor, "Egor");
  await wait(40);
  guest.set("followTo", "key-Egor");
  await wait(40);
  expect(guest.peer("Egor").camera).toBeDefined();
  expect(guest.peer("Olga").camera).toBeUndefined();
  guest.set("followTo", "key-Olga");
  await wait(40);
  expect(guest.peer("Egor").camera).toBeUndefined();
  expect(guest.peer("Olga").camera).toBeDefined();
});

it("resumes after the guest's own connection dropped", async () => {
  const owner = await join("owner", "Olga");
  const guest = await join(null, "Gleb");
  invite(owner, "Olga");
  await wait(20);
  guest.set("followTo", "key-Olga");
  await wait(40);
  await guest.leave();
  const again = await join(null, "Gleb", { doc: guest.doc });
  again.set("followTo", "key-Olga");
  await wait(40);
  expect(again.peer("Olga").camera).toEqual({ x: 1, y: 2, zoom: 1 });
});

it("refuses an invitation, a stop and a presentation from a guest", async () => {
  const owner = await join("owner", "Olga");
  const editor = await join("editor", "Egor");
  const guest = await join(null, "Gleb");
  const second = await join(null, "Gala");
  invite(guest, "Gleb");
  guest.set("stopFollowersAt", Date.now());
  guest.set("presenting", { frameId: "f", index: 0, startedAt: 1 });
  guest.set("cursor", { x: 77, y: 77 });
  await wait(40);
  for (const member of [owner, editor]) {
    const seen = member.peer("Gleb");
    expect(seen.cursor).toEqual({ x: 77, y: 77 });
    expect(seen).not.toHaveProperty("invite");
    expect(seen).not.toHaveProperty("stopFollowersAt");
    expect(seen).not.toHaveProperty("presenting");
  }
  expect(second.others()).toEqual([]);
  expect(refused).toBeGreaterThan(0);
});

it("does not let a guest speak for a member", async () => {
  const owner = await join("owner", "Olga");
  const editor = await join("editor", "Egor");
  const guest = await join(null, "Gleb", { key: "key-Olga" });
  // The guest's session key cannot be the owner's: followers look people up by it.
  expect(editor.others().filter((state) => state.user.sessionKey === "key-Olga")).toHaveLength(1);

  // A frame under the owner's client id; the id is public, it signs document edits.
  const forged = new awarenessProtocol.Awareness(new Y.Doc());
  forged.clientID = owner.awareness.clientID;
  forged.states.set(forged.clientID, { user: { name: "Olga", sessionKey: "key-Olga" }, invite: { from: "key-Olga", at: Date.now() } });
  forged.meta.set(forged.clientID, { clock: 1_000_000, lastUpdated: 0 });
  const frame = frameOf(awarenessProtocol.encodeAwarenessUpdate(forged, [forged.clientID]));
  guest.socket.send(frame);
  const stranger = await join(null, "Gala");
  stranger.socket.send(frame);
  await wait(40);
  expect(editor.others().filter((state) => state.invite)).toEqual([]);
  forged.destroy();

  // Nor claim an account.
  const claimed = editor.peer("Gleb").user;
  expect(claimed).toMatchObject({ accountId: null, handle: "" });
});

it("drops a frame it cannot read and keeps the room alive", async () => {
  const owner = await join("owner", "Olga");
  const guest = await join(null, "Gleb");
  guest.socket.send(Uint8Array.from([1, 5, 1, 9, 9, 3, 1]));
  guest.socket.send(Uint8Array.from([1]));
  guest.set("cursor", { x: 9, y: 9 });
  await wait(40);
  expect(owner.peer("Gleb").cursor).toEqual({ x: 9, y: 9 });
});

it("closes the socket of a viewer whose invitation was withdrawn while the link stays on", async () => {
  const viewer = await join("viewer", "Vera");
  const guest = await join(null, "Gleb");
  grants.viewer = { ...grants.guest };
  await connections.refreshBoardAccess(ROOM);
  await wait(40);
  expect(viewer.closed).toBe(4403);
  expect(guest.closed).toBeNull();
  // The same tab comes back as a guest under its old client id and is still heard.
  const owner = await join("owner", "Olga");
  const back = await join("viewer", "Vera", { doc: viewer.doc });
  // Its clock starts over in a new connection, and the library waits until it catches up.
  for (let beat = 0; beat < 5; beat += 1) back.set("heartbeat", beat);
  await wait(40);
  expect(back.others()).toEqual([]);
  expect(owner.peer("Vera").user.accountId).toBe("viewer");
});

it("ends everything for a guest when the link is turned off", async () => {
  const owner = await join("owner", "Olga");
  const guest = await join(null, "Gleb");
  invite(owner, "Olga");
  guest.set("followTo", "key-Olga");
  await wait(40);
  grants.guest = { allowed: false, role: null, capabilities: [], sources: [] };
  await connections.refreshBoardAccess(ROOM);
  await wait(40);
  expect(guest.closed).toBe(4403);
  expect(owner.closed).toBeNull();
});
