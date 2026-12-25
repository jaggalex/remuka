/**
 * Deck-level settings and speaker notes (ADR-337, BUILD-BRIEF §10).
 *
 * These are the server doors for API and agent callers. The web client writes the same
 * `meta` keys and the same `texts[<id>#notes]` value locally, as it already does for the
 * presentation order; the command exists so a non-browser caller can change the deck
 * without inventing a second storage shape.
 *
 * Notes are a plain shared text, not a widget field: an empty value deletes the key, one
 * transaction is one undo/audit action, and the text registry already owns the suffix.
 */
import { DECK_FORMAT_IDS, DECK_THEMES } from "@remo/deck";
import { CommandError } from "./command-error.mjs";
import { notesTextKey } from "./answer-keys.mjs";
import { Y } from "./y.mjs";

const THEME_IDS = new Set(DECK_THEMES.map((theme) => theme.id));
const FORMAT_IDS = new Set(DECK_FORMAT_IDS);
const MAX_NOTES = 20_000;

function only(input, key) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CommandError("BAD_INPUT", "input must be an object");
  }
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== key) {
    throw new CommandError("BAD_INPUT", `input must be exactly { ${key} }`);
  }
  return input[key];
}

function slide(ydoc, id) {
  if (typeof id !== "string" || !id) throw new CommandError("BAD_INPUT", "slideId is required");
  const widget = ydoc.getMap("widgets").get(id);
  if (!widget) throw new CommandError("BAD_INPUT", `no object ${id} on this board`);
  return widget;
}

export const deckCommands = {
  "board.deck.theme": {
    capabilities: ["board.edit"],
    validate(input) {
      const theme = only(input, "theme");
      if (typeof theme !== "string" || !THEME_IDS.has(theme)) {
        throw new CommandError("BAD_INPUT", "theme is not a built-in deck theme");
      }
      return { theme };
    },
    apply({ ydoc, input }) {
      ydoc.transact(() => ydoc.getMap("meta").set("deck_theme", input.theme));
      return { theme: input.theme };
    },
    events() {
      return [];
    },
  },

  "board.deck.format": {
    capabilities: ["board.edit"],
    validate(input) {
      const format = only(input, "format");
      if (typeof format !== "string" || !FORMAT_IDS.has(format)) {
        throw new CommandError("BAD_INPUT", "format must be 16:9 or 4:3");
      }
      return { format };
    },
    apply({ ydoc, input }) {
      ydoc.transact(() => ydoc.getMap("meta").set("deck_format", input.format));
      return { format: input.format };
    },
    events() {
      return [];
    },
  },

  "board.deck.notes": {
    capabilities: ["board.edit"],
    validate(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new CommandError("BAD_INPUT", "input must be an object");
      }
      const keys = Object.keys(input);
      if (keys.length !== 2 || !keys.includes("slideId") || !keys.includes("text")) {
        throw new CommandError("BAD_INPUT", "input must be exactly { slideId, text }");
      }
      if (typeof input.slideId !== "string" || !input.slideId) {
        throw new CommandError("BAD_INPUT", "slideId is required");
      }
      if (typeof input.text !== "string") {
        throw new CommandError("BAD_INPUT", "text must be a string");
      }
      if ([...input.text].length > MAX_NOTES) {
        throw new CommandError("BAD_INPUT", `notes are longer than ${MAX_NOTES}`);
      }
      return { slideId: input.slideId, text: input.text };
    },
    apply({ ydoc, input }) {
      const { slideId, text } = input;
      // The lock protects the notes as it does the text (ADR-107, ADR-367).
      if (slide(ydoc, slideId).locked) throw new CommandError("OBJECT_LOCKED", "the object is locked", 409);
      const key = notesTextKey(slideId);
      const texts = ydoc.getMap("texts");
      ydoc.transact(() => {
        if (!text) {
          texts.delete(key);
          return;
        }
        const existing = texts.get(key);
        if (existing instanceof Y.Text) {
          existing.delete(0, existing.length);
          existing.insert(0, text);
        } else {
          const value = new Y.Text();
          value.insert(0, text);
          texts.set(key, value);
        }
      });
      return { slideId, characters: [...text].length };
    },
    events() {
      return [];
    },
  },
};
