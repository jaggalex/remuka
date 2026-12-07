import { createHash } from "node:crypto";
import { CommandError } from "./command-error.mjs";
import { backTextKey, notesTextKey } from "./answer-keys.mjs";
import { sharedDelta } from "./project.mjs";
import { MAX_BATCH } from "./external-agent-command.mjs";

const fields = new Set(["x", "y", "width", "height", "content"]);
export const externalFingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function objectRevision(doc, id) {
  const texts = doc.getMap("texts");
  // Notes are part of what an agent observed (ADR-337): a revision that ignored them
  // would let an agent overwrite a note it never read.
  return externalFingerprint([
    doc.getMap("widgets").get(id),
    sharedDelta(texts.get(id)),
    sharedDelta(texts.get(backTextKey(id))),
    sharedDelta(texts.get(notesTextKey(id))),
  ]);
}

export function externalUpdateCommand(itemUpdate) {
  return {
    capabilities: ["board.edit"],
    validate(input) {
      if (!input || Object.keys(input).some(key => key !== "objects") || !Array.isArray(input.objects) ||
          !input.objects.length || input.objects.length > MAX_BATCH) {
        throw new CommandError("BAD_INPUT", "send between 1 and 200 object corrections");
      }
      const ids = new Set();
      for (const item of input.objects) {
        const { id, expectedRevision, ...patch } = item ?? {};
        if (typeof id !== "string" || !id || id.length > 200 || ids.has(id) ||
            typeof expectedRevision !== "string" || !/^[0-9a-f]{64}$/.test(expectedRevision) ||
            !Object.keys(patch).length || Object.keys(patch).some(key => !fields.has(key))) {
          throw new CommandError("BAD_INPUT", "expected unique IDs, observed revisions and supported changes");
        }
        ids.add(id);
      }
      return input;
    },
    apply({ actor, facts, input, objectId, ydoc }) {
      if (actor.type !== "external_agent" || !facts?.owned) {
        throw new CommandError("FORBIDDEN", "this command requires a room agent grant", 403);
      }
      const receipts = ydoc.getMap("externalUpdateReceipts");
      const fingerprint = externalFingerprint(input);
      const receipt = receipts.get(objectId);
      if (receipt) {
        if (fingerprint !== receipt.fingerprint) throw new CommandError("IDEMPOTENCY_CONFLICT", "key reused", 409);
        return receipt.result;
      }
      // Check the whole batch synchronously against the live doc immediately before
      // applying it. A Yjs transaction batches notifications but cannot roll back.
      for (const { id, expectedRevision, ...patch } of input.objects) {
        if (!facts.owned.has(id)) throw new CommandError("FORBIDDEN", "object was not created by this grant", 403);
        const widget = ydoc.getMap("widgets").get(id);
        if (!widget || objectRevision(ydoc, id) !== expectedRevision) {
          throw new CommandError("STALE", "object changed; read the current revision", 409);
        }
        if (widget.locked) throw new CommandError("OBJECT_LOCKED", "the object is locked", 409);
        // Delegate value limits to the same validator used by human/API edits.
        itemUpdate().validate({ id, patch });
      }
      const result = { ids: input.objects.map(({ id }) => id), fingerprint };
      ydoc.transact(() => {
        for (const { id, expectedRevision: _revision, ...patch } of input.objects) {
          itemUpdate().apply({ ydoc, input: { id, patch }, actor, capabilities: ["board.edit"] });
        }
        receipts.set(objectId, { fingerprint, result });
      });
      return result;
    },
  };
}
