/**
 * T0 experiment. A throwaway Y.Map is the control. The proposed read projection
 * is built exclusively from server rows. Neither fixture defines a production API.
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { presentationSteps } from "../../packages/doc/src/presentation.ts";
import { deckOrderCommand } from "./deck-order.mjs";
import { attachWebSocket } from "./sync-websocket.mjs";
import { testDatabaseStore } from "./test-db.mjs";
import { Y, encoding, websocketUtils } from "./y.mjs";

const database = await testDatabaseStore("T0 tour routes");
const suite = database ? describe : describe.skip;
afterAll(async () => { await database?.store.close(); });

async function routeStore(sql, board) {
  // Just the fields needed for the boundary test, including the writing actor.
  await sql.query(`CREATE TEMP TABLE route_probe (
    board text, id text, revision uuid, title text,
    PRIMARY KEY (board, id)
  ) ON COMMIT DROP`);
  await sql.query(`CREATE TEMP TABLE route_probe_audit (
    board text, id text, revision uuid, actor text
  ) ON COMMIT DROP`);
  return {
    async save(actor, id, title, expected = null) {
      if (!actor.capabilities.includes("board.edit")) throw new Error("Denied");
      const revision = randomUUID();
      const mutation = expected === null
        ? "INSERT INTO route_probe VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING"
        : "UPDATE route_probe SET revision=$3,title=$4 WHERE board=$1 AND id=$2 AND revision=$6";
      const values = [board, id, revision, title, actor.id];
      if (expected !== null) values.push(expected);
      const result = await sql.query(
        `WITH changed AS (${mutation} RETURNING board,id,revision)
         INSERT INTO route_probe_audit SELECT board,id,revision,$5 FROM changed`,
        values,
      );
      if (!result.rowCount) throw new Error("Conflict");
      return revision;
    },
    async read() {
      return (await sql.query(
        "SELECT id,revision,title FROM route_probe WHERE board=$1 ORDER BY id", [board],
      )).rows;
    },
  };
}

// Keep the server's CJS Yjs instance while calling the actual slide resolver.
function slides(doc) {
  const widgets = doc.getMap("widgets");
  return presentationSteps({
    widgets,
    readWidget: (id) => widgets.get(id),
    readWidgets: () => [...widgets.values()],
    meta: doc.getMap("meta"),
    presentation: doc.getArray("presentation"),
  }).map((step) => step.slideId);
}

async function send(socket, update) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0); // sync
  encoding.writeVarUint(encoder, 2); // update
  encoding.writeVarUint8Array(encoder, update);
  socket.send(encoding.toUint8Array(encoder));
  // WebSocket ordering puts the ping after the preceding sync frame.
  const pong = once(socket, "pong");
  socket.ping();
  await pong;
}

suite("T0 server-owned routes", () => {
  it("keeps the live deck and route revisions independent of direct, mixed and deferred edits", async () => {
    const board = randomUUID();
    const actor = { id: "author", capabilities: ["board.edit"] };
    const sql = await database.store.pool.connect();
    const server = createServer();
    const { docs, setPersistence } = websocketUtils;
    setPersistence({ bindState() {}, writeState: async () => {} });
    const { wss } = attachWebSocket({
      server,
      store: { getIamBoard: async (id) => ({ id, owner_id: actor.id }) },
      metrics: { inc() {} },
      sessionFromRequest: async () => ({ user: actor }),
      accessForBoard: async () => ({ access: { allowed: true, capabilities: actor.capabilities } }),
      linkUnlockToken: () => null,
      connections: {
        authBySocket: new WeakMap(),
        registerConnection() {},
        unregisterConnection() {},
      },
      saveAcks: { queueSaveAck() {}, dropSocket() {} },
    });
    const editor = new Y.Doc();
    let socket;
    try {
      await sql.query("BEGIN");
      const routes = await routeStore(sql, board);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/${board}`);
      await once(socket, "open");
      const live = docs.get(board);
      const widgets = editor.getMap("widgets");
      const candidate = editor.getMap("tours");
      const updates = [];
      editor.on("update", (update) => updates.push(update));
      const order = ["second", "first"];
      editor.transact(() => {
        for (const id of ["first", "second"]) widgets.set(id, { id, type: "frame" });
        deckOrderCommand().apply({ ydoc: editor, input: { order } });
      });
      await send(socket, updates.shift());
      expect(slides(live)).toEqual(order);

      const revision = await routes.save(actor, "a", "Customer");
      const other = await routes.save(actor, "b", "Employee");
      const saved = [
        { id: "a", title: "Customer", revision },
        { id: "b", title: "Employee", revision: other },
      ];
      expect(await routes.read()).toEqual(saved);
      expect(slides(live)).toEqual(order);
      const shared = live.getMap("tours");
      expect(shared.size).toBe(0);

      candidate.set("a", { title: "Direct" });
      await send(socket, updates.shift());
      expect(shared.get("a").title).toBe("Direct");
      expect(await routes.read()).toEqual(saved);

      editor.transact(() => {
        widgets.set("note", { id: "note", type: "sticker", content: "Mixed" });
        candidate.set("a", { title: "Mixed" });
      });
      await send(socket, updates.shift());
      expect(live.getMap("widgets").get("note").content).toBe("Mixed");
      expect(shared.get("a").title).toBe("Mixed");
      expect(await routes.read()).toEqual(saved);

      widgets.set("next", { id: "next", type: "frame" });
      candidate.set("b", { title: "Deferred" });
      const [dependency, delayed] = updates;
      await send(socket, delayed);
      expect(shared.has("b")).toBe(false);
      expect(await routes.read()).toEqual(saved);
      await send(socket, dependency);
      expect(shared.get("b").title).toBe("Deferred");
      expect(await routes.read()).toEqual(saved);

      await expect(routes.save({ capabilities: [] }, "a", "Denied", revision)).rejects.toThrow("Denied");
      const next = await routes.save(actor, "a", "Updated", revision);
      await expect(routes.save(actor, "a", "Stale", revision)).rejects.toThrow("Conflict");
      expect(await routes.read()).toEqual([{ id: "a", title: "Updated", revision: next }, saved[1]]);
      const audit = await sql.query("SELECT revision FROM route_probe_audit WHERE actor=$1", [actor.id]);
      expect(audit.rows.map((row) => row.revision).sort()).toEqual([revision, other, next].sort());
      const reopened = new Y.Doc();
      try {
        Y.applyUpdate(reopened, Y.encodeStateAsUpdate(live));
        expect(slides(reopened)).toEqual(order);
      } finally {
        reopened.destroy();
      }
    } finally {
      editor.destroy();
      socket?.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      docs.get(board)?.destroy();
      docs.delete(board);
      setPersistence(null);
      await sql.query("ROLLBACK");
      sql.release();
    }
  });
});
