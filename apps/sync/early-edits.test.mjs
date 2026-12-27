/** What a document received before its stored state was applied (ADR-369). */
import { describe, expect, it } from "vitest";
import { applyStored } from "./early-edits.mjs";
import { Y } from "./y.mjs";

function storedRoom() {
  const doc = new Y.Doc();
  const note = new Y.Map();
  doc.getMap("widgets").set("note", note);
  note.set("x", 1);
  doc.getMap("widgets").set("old", "stays");
  return doc;
}

/** The stored state, then only what `applyStored` returned: the room after a restart. */
function reopened(stored, early) {
  const doc = new Y.Doc();
  for (const update of stored) Y.applyUpdate(doc, update);
  if (early) Y.applyUpdate(doc, early);
  return doc.getMap("widgets").toJSON();
}

describe("edits that arrive before the stored state", () => {
  it("has nothing to report for a document nobody touched", () => {
    const stored = [Y.encodeStateAsUpdate(storedRoom())];
    const loading = new Y.Doc();
    expect(applyStored(loading, stored)).toBeNull();
    expect(loading.getMap("widgets").get("old")).toBe("stays");
    expect(applyStored(new Y.Doc(), [])).toBeNull();
  });

  it("returns an edit made in the empty document", () => {
    const stored = [Y.encodeStateAsUpdate(storedRoom())];
    const loading = new Y.Doc();
    loading.getMap("widgets").set("mine", "kept");
    const early = applyStored(loading, stored);
    expect(reopened(stored, early)).toEqual({ note: { x: 1 }, old: "stays", mine: "kept" });
    expect(applyStored(new Y.Doc(), [...stored, early])).toBeNull();
  });

  it("returns a change and a deletion of objects that were still missing", () => {
    const room = storedRoom();
    const stored = [Y.encodeStateAsUpdate(room)];
    const client = new Y.Doc();
    Y.applyUpdate(client, stored[0]);
    const before = Y.encodeStateVector(client);
    client.getMap("widgets").get("note").set("x", 2);
    client.getMap("widgets").delete("old");

    const loading = new Y.Doc();
    Y.applyUpdate(loading, Y.encodeStateAsUpdate(client, before));
    expect(loading.getMap("widgets").size, "the change waits for its object").toBe(0);

    const early = applyStored(loading, stored);
    expect(loading.getMap("widgets").toJSON()).toEqual({ note: { x: 2 } });
    expect(reopened(stored, early)).toEqual({ note: { x: 2 } });
  });

  it("does not write back a whole room that a returning client sends", () => {
    const room = storedRoom();
    room.getMap("widgets").delete("old");
    const stored = [Y.encodeStateAsUpdate(room)];
    const same = new Y.Doc();
    Y.applyUpdate(same, stored[0]);
    expect(applyStored(same, stored)).toBeNull();

    const client = new Y.Doc();
    Y.applyUpdate(client, stored[0]);
    client.getMap("widgets").set("big", "x".repeat(5000));
    const full = [Y.encodeStateAsUpdate(client)];
    const news = new Y.Doc();
    Y.applyUpdate(news, full[0]);
    news.getMap("widgets").set("late", 1);
    const early = applyStored(news, full);
    expect(early.length).toBeLessThan(200);
    expect(reopened(full, early).late).toBe(1);
  });
});
