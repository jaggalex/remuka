/** An awareness entry leaves with the last socket that renewed it (ADR-380). */
import { afterEach, expect, it } from "vitest";
import { trackPresenceOwners } from "./presence-owner.mjs";
import { Y, awarenessProtocol, encoding, websocketUtils } from "./y.mjs";
import { EventEmitter } from "node:events";

const { docs, getYDoc, setupWSConnection } = websocketUtils;
const ROOM = "test-presence-owner";
const ID = 42;

afterEach(() => {
  docs.get(ROOM)?.destroy();
  docs.delete(ROOM);
});

/** The library's own connection handler over a socket that only remembers it is open. */
function join() {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send() {}, ping() {}, close() {} });
  setupWSConnection(socket, {}, { docName: ROOM });
  trackPresenceOwners(getYDoc(ROOM));
  const say = (clock, state) => {
    const source = new awarenessProtocol.Awareness(new Y.Doc());
    source.states.set(ID, state);
    source.meta.set(ID, { clock, lastUpdated: 0 });
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, 1);
    encoding.writeVarUint8Array(frame, awarenessProtocol.encodeAwarenessUpdate(source, [ID]));
    source.destroy();
    socket.emit("message", encoding.toUint8Array(frame));
  };
  return { say, leave: () => socket.emit("close") };
}

const present = () => getYDoc(ROOM).awareness.getStates().has(ID);

it("takes a person away with the connection they came back on", () => {
  const watcher = join();
  const first = join();
  first.say(5, { user: { name: "Vera" } });
  first.leave();
  expect(present()).toBe(false);

  const second = join();
  second.say(6, { user: { name: "Vera" } });
  expect(present()).toBe(true);
  second.leave();
  expect(present()).toBe(false);
  watcher.leave();
});

it("keeps a person whose dead connection closes after they have come back", () => {
  const watcher = join();
  const dead = join();
  dead.say(5, { user: { name: "Vera" } });
  const live = join();
  live.say(6, { user: { name: "Vera" } });
  dead.leave();
  expect(present()).toBe(true);
  live.leave();
  expect(present()).toBe(false);
  watcher.leave();
});
