import { afterEach, describe, expect, it, vi } from "vitest";
import { applyAwarenessUpdate, Awareness, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import { BoardDocument } from "./board";
import { CLOSE_MOVED, CLOSE_RATE_LIMITED, CLOSE_ROOM_FULL, connectBoard, limitBackoffMs, movedTarget } from "./sync";

describe("reconnect after a write budget close (ADR-173)", () => {
  it("waits, doubles and stops at a cap", () => {
    expect(limitBackoffMs(CLOSE_RATE_LIMITED, 0)).toBe(5_000);
    expect(limitBackoffMs(CLOSE_RATE_LIMITED, 1)).toBe(10_000);
    expect(limitBackoffMs(CLOSE_RATE_LIMITED, 10)).toBe(60_000);
  });

  it("waits longer for a full room, where space returns only after a deletion", () => {
    expect(limitBackoffMs(CLOSE_ROOM_FULL, 0)).toBe(30_000);
    expect(limitBackoffMs(CLOSE_ROOM_FULL, 10)).toBe(300_000);
  });

  it("uses the server's close codes", () => {
    expect([CLOSE_RATE_LIMITED, CLOSE_ROOM_FULL]).toEqual([4429, 4413]);
  });
});

describe("a retired address (ADR-254 §6)", () => {
  it("uses 4001 and reads the origin out of the reason", () => {
    expect(CLOSE_MOVED).toBe(4001);
    expect(movedTarget("moved:https://app.remuka.com")).toBe("https://app.remuka.com");
    expect(movedTarget("moved:https://app.remuka.com/")).toBe("https://app.remuka.com");
  });

  it("refuses to invent a target from a broken or hostile reason", () => {
    expect(movedTarget("")).toBeNull();
    expect(movedTarget(undefined)).toBeNull();
    expect(movedTarget("https://app.remuka.com")).toBeNull();
    expect(movedTarget("moved:javascript:alert(1)")).toBeNull();
    expect(movedTarget("moved:not a url")).toBeNull();
  });
});

describe("presence of one document over several connections (ADR-380)", () => {
  // Nothing listens there: the clock is this side's business, before any server answers.
  const join = (board: BoardDocument) => connectBoard(board, {
    url: "ws://127.0.0.1:9", room: "test-clock", disableBroadcast: true, user: { name: "Vera", color: "#c93e0a" },
  });
  const clockOf = ({ awareness }: ReturnType<typeof join>) => awareness.meta.get(awareness.clientID)!.clock;

  it("goes on counting, so the room takes the first word of the next connection", () => {
    const board = new BoardDocument();
    const first = join(board);
    for (let x = 0; x < 40; x += 1) first.setCursor({ x, y: 0 });
    const announced = clockOf(first);
    first.disconnect();

    const second = join(board);
    expect(second.awareness.clientID).toBe(first.awareness.clientID);
    expect(clockOf(second)).toBeGreaterThan(announced);
    expect(second.awareness.getLocalState()).toEqual({ user: { name: "Vera", color: "#c93e0a" } });
    second.disconnect();
  });

  it("starts from the beginning for another document", () => {
    const first = join(new BoardDocument());
    for (let x = 0; x < 40; x += 1) first.setCursor({ x, y: 0 });
    first.disconnect();
    const other = join(new BoardDocument());
    expect(clockOf(other)).toBeLessThan(5);
    other.disconnect();
  });
});

describe("presence after a dropped connection (ADR-380)", () => {
  /** A socket the test opens and drops by hand; `heard` is the room's own presence. */
  class Wire {
    static OPEN = 1;
    static opened: Wire[] = [];
    readyState = 0;
    onopen = () => {};
    onclose = (_event: { code: number }) => {};
    constructor() { Wire.opened.push(this); }
    send(frame: Uint8Array) {
      // One byte of type, one of length: this presence is shorter than 128 bytes.
      if (frame[0] === 1) applyAwarenessUpdate(heard, frame.subarray(2, 2 + frame[1]!), this);
    }
    open() { this.readyState = 1; this.onopen(); }
    close() { this.readyState = 3; }
  }
  let heard = new Awareness(new Y.Doc());
  afterEach(() => {
    heard.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is taken back at once, drop after drop, by the same connection", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("WebSocket", Wire);
    heard = new Awareness(new Y.Doc());
    const board = new BoardDocument();
    const connection = connectBoard(board, {
      url: "ws://room", room: "test-drop", disableBroadcast: true, user: { name: "Vera", color: "#c93e0a" },
    });
    const id = connection.awareness.clientID;
    Wire.opened.at(-1)!.open();
    for (let drop = 0; drop < 3; drop += 1) {
      expect(heard.getStates().get(id)).toMatchObject({ user: { name: "Vera" } });
      const wire = Wire.opened.at(-1)!;
      wire.close();
      wire.onclose({ code: 1006 });
      removeAwarenessStates(heard, [id], null);
      vi.advanceTimersByTime(200);
      expect(Wire.opened.at(-1)).not.toBe(wire);
      expect(heard.getStates().has(id)).toBe(false);
      Wire.opened.at(-1)!.open();
    }
    expect(heard.getStates().get(id)).toMatchObject({ user: { name: "Vera" } });
    connection.disconnect();
  });
});
