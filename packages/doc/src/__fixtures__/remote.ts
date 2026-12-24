import type { Widget } from "@remo/model";
import * as Y from "yjs";
import type { BoardDocument } from "../board";

const servers = new WeakMap<BoardDocument, Y.Doc>();

/** The server and the peers behind it: writes made in one call reach the board together. */
export function remote(board: BoardDocument, write: (widgets: Y.Map<Widget>) => void): void {
  const server = servers.get(board) ?? new Y.Doc();
  servers.set(board, server);
  Y.applyUpdate(server, Y.encodeStateAsUpdate(board.doc));
  write(server.getMap<Widget>("widgets"));
  Y.applyUpdate(board.doc, Y.encodeStateAsUpdate(server), "server");
}
