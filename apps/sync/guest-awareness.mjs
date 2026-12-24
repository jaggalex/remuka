/**
 * What a public-link guest gets from the room's awareness, and what they may put there
 * (ADR-362, ADR-069).
 *
 * y-websocket sends every awareness state to every socket: names, handles, account ids,
 * cursors and cameras of the whole room. Hiding that in the interface is not privacy, so
 * the frame is rewritten here, at the guest's socket, in both directions:
 *
 * - **out:** only a person who has called everyone to their view, and only what the
 *   invitation needs: the name it is signed with and the session key. The view (camera)
 *   and the stop signal go to a guest who has accepted. Nobody else exists for a guest.
 * - **in:** only the guest's own entry, without the powers of a host. A guest cannot
 *   invite, stop followers, present, or speak for another client of the room.
 *
 * Members' sockets are not touched. State is per process and per open room, like the
 * awareness it filters.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

const MESSAGE_AWARENESS = 1;
/** An invitation is answered or stale; the client uses the same window (`follow.ts`). */
export const INVITE_MS = 30_000;
/** Awareness entries age out after 30 s of silence, so an unchanged one is repeated. */
const REPEAT_MS = 10_000;
/** A guest's session key never equals a member's: followers look a person up by the key. */
const GUEST_KEY = "link:";
/** Fields only a member may publish. Everything else unknown is dropped without a count. */
const HOST_FIELDS = ["invite", "stopFollowersAt", "presenting"];
const GUEST_FIELDS = ["cursor", "camera", "followTo", "reaction", "heartbeat"];

const isText = (value) => typeof value === "string" && value.length > 0;
const isTime = (value) => typeof value === "number" && Number.isFinite(value);

function bytesOf(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return null;
}

/** `[{ id, clock, state }]` with `state` as raw JSON text, or null for another frame. */
function readAwareness(data) {
  const bytes = bytesOf(data);
  if (!bytes?.length) return null;
  const frame = decoding.createDecoder(bytes);
  if (decoding.readVarUint(frame) !== MESSAGE_AWARENESS) return null;
  const decoder = decoding.createDecoder(decoding.readVarUint8Array(frame));
  const entries = [];
  for (let left = decoding.readVarUint(decoder); left > 0; left -= 1) {
    entries.push({
      id: decoding.readVarUint(decoder),
      clock: decoding.readVarUint(decoder),
      state: decoding.readVarString(decoder),
    });
  }
  return entries;
}

function writeAwareness(entries) {
  const update = encoding.createEncoder();
  encoding.writeVarUint(update, entries.length);
  for (const { id, clock, state } of entries) {
    encoding.writeVarUint(update, id);
    encoding.writeVarUint(update, clock);
    encoding.writeVarString(update, state);
  }
  const frame = encoding.createEncoder();
  encoding.writeVarUint(frame, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(frame, encoding.toUint8Array(update));
  return encoding.toUint8Array(frame);
}

function cameraOf(value) {
  return value && [value.x, value.y, value.zoom].every(Number.isFinite)
    ? { x: value.x, y: value.y, zoom: value.zoom }
    : null;
}

export function createGuestAwareness({ now = () => Date.now(), onRefused } = {}) {
  /** doc → what the room remembers for its guests. */
  const rooms = new WeakMap();
  /** One broadcast frame is the same buffer for every socket: read its ids once. */
  const idsByFrame = new WeakMap();

  /** Remember when a session called everyone and when it let everyone go. */
  function observe(room, state) {
    const key = state?.user?.sessionKey;
    if (!isText(key)) return;
    const { invite, stopFollowersAt } = state;
    const known = room.offers.get(key);
    if (isTime(invite?.at) && invite.at > (known?.at ?? 0)) {
      const name = [invite.name, state.user.name].find(isText) ?? "";
      room.offers.set(key, { at: invite.at, name, seenAt: now(), stopAt: known?.stopAt ?? 0 });
    }
    // An offer outlives a reload of its author, so the stop has to be remembered as well.
    const offer = room.offers.get(key);
    if (offer && isTime(stopFollowersAt)) offer.stopAt = Math.max(offer.stopAt, stopFollowersAt);
  }

  function roomOf(doc) {
    const known = rooms.get(doc);
    if (known) return known;
    const room = {
      /** session key → { at, name, seenAt, stopAt }, for as long as the room is open */
      offers: new Map(),
      /**
       * Yjs client id → account. The ids are public (they sign document edits), so a guest
       * must never write under one, not even while its owner is reconnecting.
       */
      members: new Map(),
      /** member socket → account */
      accounts: new WeakMap(),
    };
    rooms.set(doc, room);
    doc.awareness.on("update", ({ added, updated }, origin) => {
      if (!origin || !room.accounts.has(origin)) return;
      for (const id of [...added, ...updated]) {
        room.members.set(id, room.accounts.get(origin));
        observe(room, doc.awareness.getStates().get(id));
      }
    });
    return room;
  }

  function guard(socket, doc, room, { accountId, handle }) {
    const own = { id: null, raw: "null", followTo: null };
    /** client id → { json, at }: what this guest currently holds about a member. */
    const shown = new Map();
    let clock = 0;
    let answered = null;
    // The guest's copy needs growing clocks across reconnects, not the member's own ones.
    const tick = () => (clock = Math.max(clock + 1, now()));

    /** The part of a member's state this guest may see, or null when there is none. */
    function view(state) {
      const key = state?.user?.sessionKey;
      if (!isText(key)) return null;
      observe(room, state);
      const offer = room.offers.get(key);
      if (!offer) return null;
      const running = offer.at > offer.stopAt;
      const asked = running && now() - offer.seenAt < INVITE_MS;
      const following = own.followTo === key;
      if (!asked && !following) return null;
      const user = { name: offer.name, sessionKey: key };
      if (!running) return { user, stopFollowersAt: offer.stopAt };
      return {
        user,
        ...(asked ? { invite: { from: key, name: offer.name, at: offer.at } } : {}),
        ...(following ? { camera: cameraOf(state.camera) } : {}),
      };
    }

    function memberEntry(id) {
      const seen = shown.get(id);
      const visible = view(doc.awareness.getStates().get(id));
      if (!visible) {
        if (!seen) return null;
        shown.delete(id);
        return { id, clock: tick(), state: "null" };
      }
      const json = JSON.stringify(visible);
      if (seen?.json === json && now() - seen.at < REPEAT_MS) return null;
      shown.set(id, { json, at: now() });
      return { id, clock: tick(), state: json };
    }

    /** The guest's own entry comes back as it was sent: a rewritten one would replace it. */
    function ownEntry() {
      const meta = doc.awareness.meta.get(own.id);
      if (!meta) return null;
      return { id: own.id, clock: meta.clock, state: doc.awareness.getStates().has(own.id) ? own.raw : "null" };
    }

    const send = socket.send.bind(socket);
    socket.send = (data, ...rest) => {
      let ids = idsByFrame.get(data);
      if (!ids) {
        const entries = readAwareness(data);
        if (!entries) return send(data, ...rest);
        ids = entries.map((entry) => entry.id);
        idsByFrame.set(data, ids);
      }
      const entries = ids
        .map((id) => (id === own.id ? ownEntry() : memberEntry(id)))
        .filter(Boolean);
      if (entries.length) send(writeAwareness(entries), ...rest);
    };

    /** Accepting an invitation or leaving changes what this guest sees at once. */
    function answer() {
      if (answered === own.followTo || socket.readyState !== 1) return;
      answered = own.followTo;
      const ids = new Set([...doc.awareness.getStates().keys(), ...shown.keys()]);
      const entries = [...ids].filter((id) => id !== own.id).map(memberEntry).filter(Boolean);
      if (entries.length) send(writeAwareness(entries));
    }

    /** The guest's own entry with only a guest's fields, or null when it is not theirs. */
    function accept(entry) {
      const { id } = entry;
      // A client re-announces everything it hears, so foreign entries are ordinary traffic.
      if (own.id !== null && id !== own.id) return null;
      if (room.members.has(id)) {
        // The same person whose invitation was withdrawn keeps the client id of the tab.
        if (!accountId || room.members.get(id) !== accountId) return null;
        room.members.delete(id);
      }
      const state = JSON.parse(entry.state);
      own.id = id;
      own.raw = entry.state;
      own.followTo = isText(state?.followTo) ? state.followTo : null;
      if (state === null || typeof state !== "object") return { ...entry, state: "null" };
      if (HOST_FIELDS.some((field) => state[field] != null)) onRefused?.();
      const user = state.user ?? {};
      const clean = {
        user: {
          ...(isText(user.name) ? { name: user.name } : {}),
          ...(isText(user.color) ? { color: user.color } : {}),
          ...(isTime(user.joinedAt) ? { joinedAt: user.joinedAt } : {}),
          ...(isText(user.sessionKey) ? { sessionKey: GUEST_KEY + user.sessionKey } : {}),
          accountId,
          handle,
        },
      };
      for (const field of GUEST_FIELDS) if (state[field] !== undefined) clean[field] = state[field];
      return { ...entry, state: JSON.stringify(clean) };
    }

    const emit = socket.emit.bind(socket);
    socket.emit = (event, ...args) => {
      if (event !== "message") return emit(event, ...args);
      try {
        const entries = readAwareness(args[0]);
        if (!entries) return emit(event, ...args);
        const kept = entries.map(accept).filter(Boolean);
        if (!kept.length) return false;
        const handled = emit(event, writeAwareness(kept), ...args.slice(1));
        answer();
        return handled;
      } catch {
        // A frame that cannot be read is not passed on to the library either.
        onRefused?.();
        return false;
      }
    };
  }

  return {
    /**
     * Call for every socket of the room before y-websocket gets it: the first frame it
     * sends already carries everyone's state, and an invitation can be older than a guest.
     */
    join(socket, doc, { guest, accountId = null, handle = "" }) {
      const room = roomOf(doc);
      if (guest) guard(socket, doc, room, { accountId, handle });
      else room.accounts.set(socket, accountId);
    },
  };
}
