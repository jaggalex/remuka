import { addAxis } from "./table";
import { expect, it } from "vitest";
import { validFrontVisual } from "@remo/model/front-visual";
import { BoardDocument, createWidget, setStickerVisual } from "./board";
import * as Y from "yjs";

it("accepts one supported emoji or built-in key, never arbitrary content", () => {
  for (const value of ["👩🏽‍💻", "🇧🇷", "❤️", "🚀"]) expect(validFrontVisual({ kind: "emoji", value })).toBe(true);
  for (const value of ["🚀🚀", "🏽", "a", "<svg/>", "https://example.org", "", "🚀\n"]) {
    expect(validFrontVisual({ kind: "emoji", value })).toBe(false);
  }
  expect(validFrontVisual({ kind: "art", key: "__proto__" })).toBe(false);
});

it("keeps placement, table cell, links and back when changing the illustration and syncing", () => {
  const board = new BoardDocument();
  const peer = new BoardDocument();
  createWidget(board, { id: "f", type: "frame", parentId: null, x: 0, y: 0, width: 600, height: 400 });
  createWidget(board, {
    id: "a",
    type: "sticky_note",
    parentId: "f",
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    content: "Text",
  });
  addAxis(board, "f", "column", { title: "Next", firstTitle: "Now", oppositeTitle: "Row" });
  expect(board.widgets.get("a")?.cell).toBeDefined();
  const note = {
    ...board.widgets.get("a")!,
    link: { kind: "url" as const, url: "https://example.org" },
  };
  board.widgets.set("a", note);
  board.doc.getMap("texts").set("a#back", new Y.Text("Private"));
  const art = { kind: "art" as const, key: "v1/goal" };
  setStickerVisual(board, "a", art);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(board.doc));
  expect(peer.doc.getMap("texts").get("a#back")?.toString()).toBe("Private");
  expect(peer.widgets.get("a")).toEqual({ ...note, frontVisual: art });
  setStickerVisual(board, "a", { kind: "emoji", value: "👩🏽‍💻" });
  board.undo.undo();
  expect(board.widgets.get("a")?.frontVisual).toEqual(art);
  board.undo.redo();
  expect(board.widgets.get("a")?.frontVisual?.kind).toBe("emoji");
  setStickerVisual(board, "a", null);
  expect(board.widgets.get("a")).toEqual(note);
  board.widgets.set("a", { ...note, locked: true });
  setStickerVisual(board, "a", art);
  expect(board.widgets.get("a")?.frontVisual).toBeUndefined();
});
