import { isDeepStrictEqual } from "node:util";

export async function readStoredProjection(client, board, desired) {
  const widgetRows = await client.query(
    `select id, type, parent_id as "parentId", x, y, width, height, title, content,
            fill_color as "fillColor", card_theme as "cardTheme", rotation, props
       from widgets where board_id = $1`, [board],
  );
  // PostgreSQL jsonb can return keys in a different order than projectBoard.
  // Preserve the fields' existing values while removing that representational diff.
  const projected = new Map(desired.widgets.map((row) => [row.id, row]));
  for (const row of widgetRows.rows) {
    const next = projected.get(row.id);
    if (next && isDeepStrictEqual(row.props, next.props)) row.props = next.props;
  }
  const columns = await client.query(
    `select kanban_id as "kanbanId", id, title, accent, width, wip_limit as "wipLimit", position
       from kanban_columns where board_id = $1`, [board],
  );
  const swimlanes = await client.query(
    `select kanban_id as "kanbanId", id, title, position
       from kanban_swimlanes where board_id = $1`, [board],
  );
  const cards = await client.query(
    `select kanban_id as "kanbanId", card_id as "cardId", column_id as "columnId",
            swimlane_id as "swimlaneId", order_key as "orderKey"
       from kanban_cards where board_id = $1`, [board],
  );
  return { widgets: widgetRows.rows, kanban: { columns: columns.rows, swimlanes: swimlanes.rows, cards: cards.rows } };
}

export async function writeProjectionChanges(store, client, room, next, { widgetDiff, columnDiff, swimlaneDiff, cardDiff }) {
  for (const row of widgetDiff.removed) {
    await client.query("delete from widgets where board_id = $1 and id = $2", [
      room.docName,
      row.id,
    ]);
  }
  await store.upsertWidgets(client, room.docName, [...widgetDiff.inserted, ...widgetDiff.updated]);

  for (const row of columnDiff.removed) {
    await client.query(
      "delete from kanban_columns where board_id = $1 and kanban_id = $2 and id = $3",
      [room.docName, row.kanbanId, row.id],
    );
  }
  await store.upsertKanbanColumns(client, room.docName, [
    ...columnDiff.inserted,
    ...columnDiff.updated,
  ]);

  for (const row of swimlaneDiff.removed) {
    await client.query(
      "delete from kanban_swimlanes where board_id = $1 and kanban_id = $2 and id = $3",
      [room.docName, row.kanbanId, row.id],
    );
  }
  await store.upsertKanbanSwimlanes(client, room.docName, [
    ...swimlaneDiff.inserted,
    ...swimlaneDiff.updated,
  ]);

  for (const row of cardDiff.removed) {
    await client.query(
      "delete from kanban_cards where board_id = $1 and kanban_id = $2 and card_id = $3",
      [room.docName, row.kanbanId, row.cardId],
    );
  }
  await store.upsertKanbanCards(client, room.docName, [...cardDiff.inserted, ...cardDiff.updated]);

  // The document names the board, but an empty `meta.title` is not a statement that
  // the name was cleared: a board created through the API has a row title and an
  // untouched document. Writing `''` here made a named board look legacy, so the next
  // open dropped the guard and seeded a template over it (ADR: seed once, not on every
  // reload). Keep the stored name until the document has one of its own.
  await client.query(
    `update boards
        set title = coalesce(nullif($2, ''), title), updated_at = now()
      where id = $1`,
    [room.docName, next.title ?? ""],
  );
}
