/**
 * An edit made while its room is still loading (ADR-369): it is acknowledged from the log and
 * not before, and it is in the log without waiting for the last person to leave.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeSaveAck } from "./save-ack.mjs";
import { createSaveAcks } from "./sync-save-ack.mjs";
import { ensureBoard, testDatabaseStore } from "./test-db.mjs";
import { Y } from "./y.mjs";

const database = await testDatabaseStore("early edits");
const store = database?.store ?? null;
let count = 0;

(store ? describe : describe.skip)("an edit before the room has loaded", () => {
  let board;
  beforeEach(async () => {
    board = `test-early-${Date.now()}-${++count}`;
    await ensureBoard(store, board);
  });
  afterAll(async () => {
    await store.pool.query("delete from boards where id like 'test-early-%'").catch(() => {});
    await store.close().catch(() => {});
  });

  /** Start a load that waits for `open`, with one socket asking whether it is saved. */
  function slowLoad() {
    const gate = Promise.withResolvers();
    const read = store.readRoomStateInTenant;
    store.readRoomStateInTenant = async function (docName) {
      await gate.promise;
      return read.call(this, docName);
    };
    const doc = new Y.Doc();
    const socket = { readyState: 1, send: vi.fn() };
    const acks = createSaveAcks({
      store, getYDoc: () => doc, authBySocket: new WeakMap(), emitMetric() {},
    });
    store.onPersisted = acks.flushSaveAcks;
    const bound = store.bindState(board, doc).finally(() => {
      store.readRoomStateInTenant = read;
    });
    acks.markSyncReady(socket);
    return { doc, socket, acks, bound, open: gate.resolve, fail: gate.reject };
  }

  /** What another process would read now, with the room still open here. */
  async function inDatabase() {
    const copy = new Y.Doc();
    await store.withRoomTenant(board, () => store.loadRoomStateInTenant(board, copy));
    return copy.getMap("widgets").toJSON();
  }

  it("is acknowledged only when it is in the log, with the room still open", async () => {
    const { doc, socket, acks, bound, open } = slowLoad();
    doc.getMap("widgets").set("early", "kept");
    acks.queueSaveAck(board, socket, 3);
    expect(store.hasPendingWrites(board)).toBe(true);
    expect(socket.send).not.toHaveBeenCalled();

    let atAck = null;
    socket.send.mockImplementation(() => { atAck = inDatabase(); });
    open();
    await bound;
    expect(socket.send, "the load alone saves nothing").not.toHaveBeenCalled();
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledWith(encodeSaveAck(3)), 5000);
    expect(await atAck).toEqual({ early: "kept" });
    await store.writeState(board, doc);
    expect(await inDatabase()).toEqual({ early: "kept" });
  });

  it("answers a person who changed nothing as soon as the room has loaded", async () => {
    const { doc, socket, acks, bound, open } = slowLoad();
    acks.queueSaveAck(board, socket, 0);
    expect(socket.send).not.toHaveBeenCalled();
    open();
    await bound;
    expect(socket.send).toHaveBeenCalledWith(encodeSaveAck(0));
    await store.writeState(board, doc);
  });

  it("is not acknowledged by a flush of the document that was there before", async () => {
    const previous = new Y.Doc();
    await store.bindState(board, previous);
    previous.getMap("widgets").set("before", 1);
    const { doc, socket, acks, bound, open } = slowLoad();
    doc.getMap("widgets").set("early", "kept");
    acks.queueSaveAck(board, socket, 5);
    // The load first flushes the previous document, which reports a finished write.
    await vi.waitFor(async () => expect(await inDatabaseNow()).toBe(true), 5000);
    expect(socket.send).not.toHaveBeenCalled();
    open();
    await bound;
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledWith(encodeSaveAck(5)), 5000);
    expect(await inDatabase()).toEqual({ before: 1, early: "kept" });
    await store.writeState(board, doc);
  });

  /** The previous document has been folded into the snapshot. */
  async function inDatabaseNow() {
    const { rows } = await store.pool.query("select snapshot is not null as done from boards where id = $1", [board]);
    return rows[0].done;
  }

  it("is never acknowledged when the load fails", async () => {
    const { doc, socket, acks, bound, fail } = slowLoad();
    doc.getMap("widgets").set("early", "lost here, kept by the client");
    acks.queueSaveAck(board, socket, 7);
    fail(new Error("database down"));
    await expect(bound).rejects.toThrow("database down");
    expect(socket.send).not.toHaveBeenCalled();
    expect(store.loadingRooms.size).toBe(0);
  });

  it("reaches the log when its author leaves before the load ends", async () => {
    const { doc, bound, open } = slowLoad();
    doc.getMap("widgets").set("early", "kept");
    const left = store.writeState(board, doc);
    open();
    await bound;
    await left;
    expect(await inDatabase()).toEqual({ early: "kept" });
  });
});
