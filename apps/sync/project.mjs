/**
 * Board projection: Yjs document → relational rows.
 *
 * Kept pure on purpose: it takes a `Y.Doc` and returns plain rows, so it can be
 * unit-tested without a database and reused by any writer (the sync service now,
 * a backfill job later).
 */
import { displayTextOf, isRichDelta, toMarkdown } from "@remo/text";
import { Y } from "./y.mjs";

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value) => (typeof value === "string" ? value : null);
const isMap = (value) => value instanceof Y.Map;

/** A shared text value as a delta; a plain `Y.Text` is a one-op delta. */
export function sharedDelta(shared) {
  if (typeof shared?.toDelta !== "function") {
    const plain = typeof shared?.toString === "function" ? shared.toString() : "";
    return plain ? [{ insert: plain }] : [];
  }
  return shared
    .toDelta()
    .filter((op) => typeof op.insert === "string" && op.insert.length > 0)
    .map((op) =>
      op.attributes && Object.keys(op.attributes).length
        ? { insert: op.insert, attributes: op.attributes }
        : { insert: op.insert },
    );
}

/**
 * Text lives in its own `Y.Text` per widget (it merges and streams better than a
 * field on the record), so the projection reads it from there and falls back to the
 * imported title/content only when a widget has never been edited.
 */
export function widgetText(doc, id, widget) {
  const shared = doc.getMap("texts").get(id);
  if (shared) return sharedText(shared);
  if (typeof widget.title === "string" && widget.title) return widget.title;
  return typeof widget.content === "string" ? widget.content : null;
}

/**
 * Plain text of a shared text value.
 *
 * `Y.XmlText.toString()` serializes its marks (`<bold>Hello</bold>`), so the read API
 * and search must read the delta. A block-formatted last line stores a terminating
 * newline (ADR-252 §2.2); it is a line terminator, not a second empty line, so plain
 * text drops it. A plain value is unchanged.
 */
export function sharedText(shared) {
  return displayTextOf(sharedDelta(shared));
}

/**
 * The widget's Markdown, or null when its text carries no mark and no line format.
 *
 * The projection keeps both views (ADR-252 §11 stage 7): `content` stays plain for
 * search, cards and export, and `props.markdown` is the dialect a client or an agent
 * reads back. Text without formatting has no Markdown of its own — it is the same
 * characters — so the field is absent rather than a second copy.
 */
export function widgetMarkdown(doc, id) {
  const shared = doc.getMap("texts").get(id);
  if (typeof shared?.toDelta !== "function") return null;
  const delta = sharedDelta(shared);
  return isRichDelta(delta) ? toMarkdown(delta) : null;
}

/**
 * Modelled extras worth keeping in the read path: a sticker or lane caption, a shape
 * kind, connector endpoints and card fields. Absent keys are dropped so the column
 * stays small.
 *
 * `markdown` is the formatted text of the widget when it has any (ADR-252); the plain
 * `content` column stays the same characters without marks, so a search index and a
 * client that does not read Markdown both keep working.
 */
export function projectProps(widget, markdown = null) {
  const props = {};
  if (markdown) props.markdown = markdown;
  // The interface label (ADR-165): search and presentation read it, the canvas does not.
  if (typeof widget.name === "string" && widget.name) props.name = widget.name;
  if (typeof widget.label === "string") props.label = widget.label;
  if (widget.shapeKind) props.shapeKind = widget.shapeKind;
  // Connector endpoints: which two objects a line joins.
  if (widget.start?.item) props.startItem = widget.start.item;
  if (widget.end?.item) props.endItem = widget.end.item;
  if (widget.arrow) props.arrow = widget.arrow;
  // Card fields (ADR-106 amendment): the read API and the search projection keep
  // them next to the card, not in a separate table.
  if (widget.status) props.status = widget.status;
  if (widget.assigneeId) props.assigneeId = widget.assigneeId;
  if (widget.assigneeName) props.assigneeName = widget.assigneeName;
  if (widget.startAt) props.startAt = widget.startAt;
  if (widget.dueAt) props.dueAt = widget.dueAt;
  if (Array.isArray(widget.tagIds) && widget.tagIds.length) props.tagIds = widget.tagIds;
  // A table section keeps its axes in the projection, and a member keeps the cell it
  // belongs to (ADR-196, ADR-199). The read path and the agent see the same structure.
  if (widget.cell && typeof widget.cell === "object") {
    const rowId = str(widget.cell.rowId);
    const columnId = str(widget.cell.columnId);
    if (rowId && columnId) props.cell = { rowId, columnId };
  }
  // Image objects (ADR-249): the projection is what the read API, the GC and the
  // "is this file used in this room" check see. Without `fileId` here a file would look
  // unused and the read route would answer 404 for a picture that is on the board.
  if (widget.type === "image") {
    const fileId = str(widget.fileId);
    if (fileId) props.fileId = fileId;
    if (typeof widget.naturalWidth === "number") props.naturalWidth = widget.naturalWidth;
    if (typeof widget.naturalHeight === "number") props.naturalHeight = widget.naturalHeight;
    if (typeof widget.dominantColor === "string" && widget.dominantColor) {
      props.dominantColor = widget.dominantColor;
    }
    if (typeof widget.alt === "string" && widget.alt) props.alt = widget.alt;
  }
  if (widget.layout?.kind === "table") {
    const spans = Array.isArray(widget.layout.spans)
      ? widget.layout.spans
          .map((span) => ({
            rowId: str(span?.rowId) ?? "",
            columnId: str(span?.columnId) ?? "",
            rowSpan: Math.max(1, Math.round(Number(span?.rowSpan) || 1)),
            columnSpan: Math.max(1, Math.round(Number(span?.columnSpan) || 1)),
          }))
          .filter((span) => span.rowId && span.columnId)
      : [];
    props.table = {
      active: widget.layout.active !== false,
      columns: Array.isArray(widget.layout.columns)
        ? widget.layout.columns.map((axis) => ({
            id: str(axis?.id) ?? "",
            title: str(axis?.title) ?? "",
          }))
        : [],
      rows: Array.isArray(widget.layout.rows)
        ? widget.layout.rows.map((axis) => ({
            id: str(axis?.id) ?? "",
            title: str(axis?.title) ?? "",
          }))
        : [],
      ...(spans.length ? { spans } : {}),
    };
  }
  return Object.keys(props).length ? props : null;
}

/** @returns visible widgets of a board document. */
export function projectWidgets(doc, ids) {
  const widgets = [];
  const source = doc.getMap("widgets");
  function project(widget, id) {
    if (!widget || typeof widget !== "object") return;
    const text = widgetText(doc, id, widget);
    widgets.push({
      id,
      type: str(widget.type) ?? "unknown",
      parentId: str(widget.parentId),
      x: num(widget.x),
      y: num(widget.y),
      width: num(widget.width),
      height: num(widget.height),
      title: widget.type === "card" ? text : str(widget.title),
      content: widget.type === "card" ? str(widget.content) : text,
      fillColor: str(widget.style?.fillColor),
      cardTheme: str(widget.style?.cardTheme),
      // The real angle, in the column that has existed since the first projection
      // (ADR-209 left it at 0; ADR-271 puts the value back).
      rotation: num(widget.rotation) ?? 0,
      props: projectProps(widget, widgetMarkdown(doc, id)),
    });
  }
  if (ids) {
    for (const id of ids) project(source.get(id), id);
    return widgets;
  }
  source.forEach(project);
  return widgets.sort((a, b) => a.id.localeCompare(b.id));
}

/** @returns the kanban matrices of a board document, flattened. */
export function projectKanban(doc) {
  const columns = [];
  const swimlanes = [];
  const cards = [];

  doc.getMap("kanbans").forEach((kanban, kanbanId) => {
    // An editor can write any value here; the mirror skips what it cannot read rather
    // than stop the room from opening (ADR-160).
    if (!(kanban instanceof Y.Map)) return;
    const columnArray = kanban.get("columns");
    const swimlaneArray = kanban.get("swimlanes");
    const cardMap = kanban.get("cards");

    if (columnArray instanceof Y.Array) {
      columnArray.toArray().filter(isMap).forEach((column, index) => {
        columns.push({
          kanbanId,
          id: String(column.get("id")),
          title: str(column.get("title")) ?? "",
          accent: str(column.get("accent")),
          width: num(column.get("width")),
          wipLimit: num(column.get("wipLimit")),
          position: index,
        });
      });
    }

    if (swimlaneArray instanceof Y.Array) {
      swimlaneArray.toArray().filter(isMap).forEach((lane, index) => {
        swimlanes.push({
          kanbanId,
          id: String(lane.get("id")),
          title: str(lane.get("title")) ?? "",
          position: index,
        });
      });
    }

    if (cardMap instanceof Y.Map) {
      cardMap.forEach((placement, cardId) => {
        if (!isMap(placement)) return;
        cards.push({
          kanbanId,
          cardId,
          columnId: str(placement.get("columnId")) ?? "",
          swimlaneId: str(placement.get("swimlaneId")) ?? "",
          orderKey: str(placement.get("order")) ?? "n",
        });
      });
    }
  });

  const byPosition = (a, b) =>
    a.kanbanId.localeCompare(b.kanbanId) || a.position - b.position;
  return {
    columns: columns.sort(byPosition),
    swimlanes: swimlanes.sort(byPosition),
    cards: cards.sort((a, b) =>
      a.kanbanId.localeCompare(b.kanbanId) || a.cardId.localeCompare(b.cardId),
    ),
  };
}

/** Board title, stored in the document so it syncs like everything else. */
export function projectMeta(doc) {
  const title = doc.getMap("meta").get("title");
  return { title: typeof title === "string" ? title : "" };
}

export function projectBoard(doc) {
  return {
    title: projectMeta(doc).title,
    widgets: projectWidgets(doc),
    kanban: projectKanban(doc),
  };
}

/**
 * Compare a previous projection with a new one.
 *
 * The projection is refreshed on a debounce while people edit; rewriting every
 * row each time would churn the table for no reason, so only rows that actually
 * changed are written.
 */
export function diffRows(previous, next, key) {
  const before = new Map(previous.map((row) => [key(row), JSON.stringify(row)]));
  const after = new Map(next.map((row) => [key(row), JSON.stringify(row)]));

  const inserted = [];
  const updated = [];
  const removed = [];

  for (const [id, json] of after) {
    const existing = before.get(id);
    if (existing === undefined) inserted.push(next.find((row) => key(row) === id));
    else if (existing !== json) updated.push(next.find((row) => key(row) === id));
  }
  for (const id of before.keys()) {
    if (!after.has(id)) removed.push(previous.find((row) => key(row) === id));
  }

  return { inserted, updated, removed };
}
