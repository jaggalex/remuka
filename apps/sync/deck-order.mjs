/**
 * `board.deck.order` — the server door for the deck order (ADR-337).
 *
 * `presentation` is still the only order and `presentation_configured` the only "edited"
 * flag (ADR-108, ADR-165). The client writes the array locally as before; this command is
 * for agents and API callers, which send the whole list rather than a toggle.
 *
 * A missing id is rejected rather than dropped. The caller read a stale order, and a
 * silent drop would hide the race; de-duplication is refused for the same reason. The
 * client's `setPresentationOrder` already filters local edits, but a server command must
 * not guess which duplicate the caller meant.
 *
 * No domain event: the command runner audits the action, and presentation order has no
 * event type (ADR-337). Inventing one would duplicate the audit row.
 */
import { CommandError } from "./command-error.mjs";

const MAX_ORDER = 500;

export function deckOrderCommand() {
  return {
    capabilities: ["board.edit"],

    validate(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new CommandError("BAD_INPUT", "input must be an object");
      }
      const keys = Object.keys(input);
      if (keys.length !== 1 || keys[0] !== "order") {
        throw new CommandError("BAD_INPUT", "input must be exactly { order }");
      }
      const order = input.order;
      if (!Array.isArray(order)) {
        throw new CommandError("BAD_INPUT", "order must be an array");
      }
      if (order.length > MAX_ORDER) {
        throw new CommandError("BAD_INPUT", `order is longer than ${MAX_ORDER}`);
      }
      const seen = new Set();
      for (const id of order) {
        if (typeof id !== "string" || id.length === 0) {
          throw new CommandError("BAD_INPUT", "every order entry must be a non-empty string");
        }
        if (seen.has(id)) throw new CommandError("BAD_INPUT", `duplicate id ${id}`);
        seen.add(id);
      }
      return { order };
    },

    apply({ ydoc, input }) {
      const widgets = ydoc.getMap("widgets");
      for (const id of input.order) {
        if (!widgets.has(id)) throw new CommandError("BAD_INPUT", `no object ${id} on this board`);
      }
      const presentation = ydoc.getArray("presentation");
      ydoc.transact(() => {
        presentation.delete(0, presentation.length);
        presentation.push(input.order);
        ydoc.getMap("meta").set("presentation_configured", "1");
      });
      return { ids: [...input.order] };
    },

    events() {
      return [];
    },
  };
}
