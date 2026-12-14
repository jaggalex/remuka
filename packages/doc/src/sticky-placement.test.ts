import { expect, it } from "vitest";
import { BoardDocument, createSticky, createWidget } from "./board";

it("only explicit placement joins the smallest ordinary frame, without adopting floating siblings", () => {
  const board = new BoardDocument();
  const at = { x: 10, y: 20 };
  for (const width of [800, 500]) {
    createWidget(board, { ...at, id: String(width), type: "frame", parentId: null, width, height: 400 });
  }
  createSticky(board, "floating", at);
  createSticky(board, "placed", at, "yellow", true);
  createSticky(board, "outside", { x: 900, y: 0 }, "yellow", true);
  expect(board.readWidget("placed")?.parentId).toBe("500");
  expect(board.readWidget("outside")?.parentId).toBeNull();
  expect(board.readWidget("floating")?.parentId).toBeNull();
});
