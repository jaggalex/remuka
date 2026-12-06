/**
 * Applying a verified board backup to a room document (ADR-071, ADR-249 §5.3).
 *
 * The browser used to do this with `loadBoard`; a backup with pictures has to be applied
 * on the server instead, because the bytes go through the image pipeline and the
 * `fileId`s are rewritten there. This module is the one writer of that replacement: the
 * document is rebuilt from the plain maps the format defines, never from a Yjs update, so
 * an import cannot smuggle in a type the backup does not describe.
 *
 * `fileIds` maps an old asset id to the id the target organisation now has. An asset
 * without bytes stays in the document under its old id: the read route cannot resolve it,
 * and the object shows the "unavailable" placeholder instead of disappearing (§9.6).
 */
import { DECK_FORMAT_IDS, DECK_THEMES } from "@remo/deck";
import { backTextKey, notesTextKey } from "./answer-keys.mjs";
import { Y } from "./y.mjs";

/**
 * Deck settings the backup owns (ADR-337, Amendment 06.12.2026).
 *
 * The theme is data, not a UI token: only the six ids the first release ships are
 * restored, so a hand-edited bundle cannot put an unknown string in `meta` and make the
 * render context fall back silently. The ids and formats come from `@remo/deck`, the same
 * table the builder uses; `deck_format` has exactly two sizes.
 */
const DECK_THEME_IDS = new Set(DECK_THEMES.map((theme) => theme.id));
const DECK_FORMATS = new Set(DECK_FORMAT_IDS);

function plainWidgets(bundle) {
  const widgets = bundle?.widgets;
  if (!widgets || typeof widgets !== "object") return [];
  return Object.values(widgets).filter(
    (widget) => widget && typeof widget.id === "string" && typeof widget.type === "string",
  );
}

/** A text value that keeps the marks the backup carried (ADR-024, ADR-252). */
function textValue(delta, plain) {
  const ops = Array.isArray(delta)
    ? delta.filter((op) => op && typeof op.insert === "string" && op.insert.length > 0)
    : [];
  if (!ops.length) {
    const text = new Y.Text();
    if (typeof plain === "string" && plain) text.insert(0, plain);
    return text;
  }
  const rich = ops.some((op) => op.attributes && Object.keys(op.attributes).length);
  // The editor upgrades a plain value to `XmlText` on its first mark; starting there
  // when the backup already has marks avoids a second representation of the same text.
  const text = rich ? new Y.XmlText() : new Y.Text();
  text.applyDelta(ops);
  return text;
}

/** Nested `Y.Map`/`Y.Array` shape of one kanban matrix (the writer in `@remo/doc`). */
function writeKanban(kanbans, kanbanId, state) {
  if (!state || typeof state !== "object") return;
  const kanban = new Y.Map();
  kanbans.set(kanbanId, kanban);
  kanban.set("newColumnWidth", Number(state.newColumnWidth) || 574.6);
  kanban.set("headerHeight", Number(state.headerHeight) || 96);

  const columns = new Y.Array();
  for (const column of Array.isArray(state.columns) ? state.columns : []) {
    if (!column || typeof column.id !== "string") continue;
    const entry = new Y.Map();
    entry.set("id", column.id);
    entry.set("title", String(column.title ?? ""));
    entry.set("accent", String(column.accent ?? ""));
    entry.set("width", Number(column.width) || 574.6);
    if (column.wipLimit != null) entry.set("wipLimit", Number(column.wipLimit));
    columns.push([entry]);
  }
  kanban.set("columns", columns);

  const swimlanes = new Y.Array();
  for (const lane of Array.isArray(state.swimlanes) ? state.swimlanes : []) {
    if (!lane || typeof lane.id !== "string") continue;
    const entry = new Y.Map();
    entry.set("id", lane.id);
    entry.set("title", String(lane.title ?? ""));
    swimlanes.push([entry]);
  }
  kanban.set("swimlanes", swimlanes);

  const cards = new Y.Map();
  for (const [cardId, placement] of Object.entries(state.cards ?? {})) {
    if (!placement || typeof placement !== "object") continue;
    const entry = new Y.Map();
    entry.set("columnId", String(placement.columnId ?? ""));
    entry.set("swimlaneId", String(placement.swimlaneId ?? ""));
    entry.set("order", String(placement.order ?? "n"));
    cards.set(cardId, entry);
  }
  kanban.set("cards", cards);
}

/**
 * Replace a room's document with a verified backup.
 *
 * The title follows the existing import: a room that already has a name keeps it, and an
 * untitled room takes the backup's. The deck settings and the answers state are document
 * state, so they are replaced exactly: an absent key deletes the live one. That is what
 * keeps a deliberately empty deck empty — `presentation_configured` is restored even when
 * the order array is empty (ADR-165, ADR-337). No other `meta` key is touched.
 *
 * @param {Y.Doc | any} doc a live room document
 * @param {any} bundle verified backup content (`manifest` already checked)
 * @param {{ fileIds?: Map<string, string> }} [options]
 */
export function applyBoardBackup(doc, bundle, { fileIds = new Map() } = {}) {
  const widgets = doc.getMap("widgets");
  const texts = doc.getMap("texts");
  const kanbans = doc.getMap("kanbans");
  const meta = doc.getMap("meta");
  const groupNames = doc.getMap("groupNames");
  const tags = doc.getMap("tags");
  const presentation = doc.getArray("presentation");

  doc.transact(() => {
    widgets.clear();
    texts.clear();
    kanbans.clear();
    groupNames.clear();
    tags.clear();
    presentation.delete(0, presentation.length);

    for (const source of plainWidgets(bundle)) {
      const widget = { ...source };
      if (
        widget.type === "image" &&
        typeof widget.fileId === "string" &&
        fileIds.has(widget.fileId)
      ) {
        widget.fileId = fileIds.get(widget.fileId);
      }
      widgets.set(widget.id, widget);
      const fallback =
        typeof bundle.texts?.[widget.id] === "string"
          ? bundle.texts[widget.id]
          : (widget.title ?? widget.content ?? "");
      texts.set(widget.id, textValue(bundle.textDeltas?.[widget.id], fallback));
      // Notes are generic: any widget can be a slide, so the key is restored for
      // every widget, not only for a sticky (ADR-337).
      const notesKey = notesTextKey(widget.id);
      const notesPlain = typeof bundle.texts?.[notesKey] === "string" ? bundle.texts[notesKey] : "";
      const notesDelta = bundle.textDeltas?.[notesKey];
      if (
        notesPlain.trim().length > 0 ||
        (Array.isArray(notesDelta) &&
          notesDelta.some((op) => typeof op?.insert === "string" && op.insert.length > 0))
      ) {
        texts.set(notesKey, textValue(notesDelta, notesPlain));
      }
      // The back side is the second text of a sticky note (ADR-320). Old bundles have
      // no such key; an empty value means the sticker was one-sided.
      if (widget.type === "sticky_note") {
        const key = backTextKey(widget.id);
        const backPlain = typeof bundle.texts?.[key] === "string" ? bundle.texts[key] : "";
        const backDelta = bundle.textDeltas?.[key];
        const hasBack =
          backPlain.trim().length > 0 ||
          (Array.isArray(backDelta) &&
            backDelta.some((op) => typeof op?.insert === "string" && op.insert.length > 0));
        if (hasBack) texts.set(key, textValue(backDelta, backPlain));
      }
    }

    // A connector that lost an endpoint during remapping has nothing to join.
    for (const [id, widget] of [...widgets.entries()]) {
      if (widget?.type !== "connector") continue;
      if (!widget.start?.item || !widget.end?.item) widgets.delete(id);
    }

    for (const [groupId, name] of Object.entries(bundle.groupNames ?? {})) {
      groupNames.set(groupId, name);
    }
    for (const [tagId, tag] of Object.entries(bundle.tags ?? {})) {
      tags.set(tagId, tag);
    }
    if (Array.isArray(bundle.presentation) && bundle.presentation.length) {
      presentation.push(bundle.presentation);
    }
    // Deck settings are live document state and the backup owns them, so an absent key
    // deletes the target's value instead of leaving a stale theme or format behind.
    // `presentation_configured` is restored even for an empty deck: `[]` with the flag
    // means "deliberately empty", while no flag means "never edited" (ADR-165, ADR-337).
    const deckTheme = bundle.meta?.deck_theme;
    if (typeof deckTheme === "string" && DECK_THEME_IDS.has(deckTheme)) {
      meta.set("deck_theme", deckTheme);
    } else {
      meta.delete("deck_theme");
    }
    const deckFormat = bundle.meta?.deck_format;
    if (typeof deckFormat === "string" && DECK_FORMATS.has(deckFormat)) {
      meta.set("deck_format", deckFormat);
    } else {
      meta.delete("deck_format");
    }
    if (bundle.meta?.presentation_configured === "1") {
      meta.set("presentation_configured", "1");
    } else {
      meta.delete("presentation_configured");
    }
    for (const [kanbanId, state] of Object.entries(bundle.kanbans ?? {})) {
      writeKanban(kanbans, kanbanId, state);
    }

    // The confirmed side of a section is board state (ADR-320); restore returns the
    // state the backup saw, not what the live room had a moment ago.
    for (const key of [...meta.keys()]) {
      if (key.startsWith("answers:")) meta.delete(key);
    }
    for (const [key, value] of Object.entries(bundle.meta ?? {})) {
      if (key.startsWith("answers:") && value === "1") meta.set(key, "1");
    }

    const cover = bundle.meta?.coverFrameId;
    if (typeof cover === "string" && widgets.get(cover)?.type === "frame") meta.set("coverFrameId", cover);
    else meta.delete("coverFrameId");

    if (!meta.get("title")) {
      const title = bundle.board?.title ?? bundle.meta?.title;
      if (typeof title === "string" && title.trim()) meta.set("title", title.trim());
    }
  });

  return { widgets: widgets.size, kanbans: kanbans.size };
}

/** How many pictures came back with bytes and how many will show a placeholder. */
export function assetOutcome(bundle) {
  let restored = 0;
  let placeholders = 0;
  for (const asset of Array.isArray(bundle?.assets) ? bundle.assets : []) {
    if (typeof asset?.data === "string" && asset.data.length) restored += 1;
    else placeholders += 1;
  }
  return { restored, placeholders };
}
