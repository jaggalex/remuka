import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { applyAgentPlan } from "./agentPlan";
import { BoardDocument } from "./board";
import { planTidy } from "./tidyPlan";

/**
 * Tidying without an agent (ADR-379), in the frame the rail draws: 640 × 420 with stickers of
 * the default 161 × 185. Two or three of them always fit, whatever else stands there.
 */

const STICKER = { width: 161, height: 185 };

function widget(id: string, type: Widget["type"], patch: Partial<Widget> = {}): Widget {
  return { id, type, parentId: null, x: 0, y: 0, ...STICKER, ...patch };
}

function room(...widgets: Widget[]): BoardDocument {
  const board = new BoardDocument();
  board.transact(() => {
    for (const item of widgets) board.widgets.set(item.id, item);
  });
  return board;
}

const frame = (patch: Partial<Widget> = {}) =>
  widget("frame", "frame", { width: 640, height: 420, title: "Frame", ...patch });
const inside = (id: string, x: number, y: number, patch: Partial<Widget> = {}) =>
  widget(id, "sticky_note", { x, y, parentId: "frame", ...patch });

function boxes(board: BoardDocument, ids: readonly string[], strategy: Parameters<typeof planTidy>[2] = "auto") {
  const { plan } = planTidy(board, ids, strategy);
  return (plan.placements ?? []).map((placement) => {
    const { width, height } = board.readWidget(placement.id)!;
    return {
      id: placement.id,
      left: placement.x - width / 2,
      right: placement.x + width / 2,
      top: placement.y - height / 2,
      bottom: placement.y + height / 2,
    };
  });
}

type Box = ReturnType<typeof boxes>[number];
const cross = (a: Omit<Box, "id">, b: Omit<Box, "id">) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

function expectApart(list: readonly Box[]) {
  list.forEach((a, index) =>
    list.slice(index + 1).forEach((b) => expect(cross(a, b), `${a.id} and ${b.id}`).toBe(false)),
  );
}

describe("planTidy in a frame of the default size", () => {
  it.each([2, 3])("puts %i stickers in one row", (total) => {
    const stickers = Array.from({ length: total }, (_, index) => inside(`s${index}`, index * 40 - 60, index * 30));
    for (const strategy of ["auto", "type", "prefix", "grid"] as const) {
      const placed = boxes(room(frame(), ...stickers), ["frame"], strategy);
      expect(placed).toHaveLength(total);
      expect(new Set(placed.map((box) => box.top)).size, strategy).toBe(1);
      expectApart(placed);
      for (const box of placed) {
        expect(box.left).toBeGreaterThanOrEqual(-320);
        expect(box.right).toBeLessThanOrEqual(320);
        expect(box.bottom).toBeLessThanOrEqual(210);
      }
    }
  });

  it("fits stickers beside a wide text, which an even grid refuses", () => {
    const placed = boxes(
      room(frame(), inside("a", 0, 0), inside("b", 20, 0), widget("t", "text", { width: 500, height: 60, parentId: "frame" })),
      ["frame"],
    );
    expect(placed).toHaveLength(3);
    expectApart(placed);
  });

  it("goes around a locked sticker and leaves it alone", () => {
    const board = room(frame(), inside("a", 0, 0), inside("b", 20, 0), inside("pin", -200, -60, { locked: true }));
    const placed = boxes(board, ["frame"]);
    expect(placed.map((box) => box.id).sort()).toEqual(["a", "b"]);
    const pin = { left: -280.5, right: -119.5, top: -152.5, bottom: 32.5 };
    for (const box of placed) expect(cross(box, pin), box.id).toBe(false);
    expectApart(placed);
  });

  it("lays out a frame that stands in another frame, and both when both are chosen", () => {
    const outer = widget("outer", "frame", { width: 1600, height: 1000 });
    const board = room(outer, frame({ parentId: "outer" }), inside("a", 0, 0), inside("b", 20, 0),
      widget("c", "sticky_note", { x: 600, y: 300, parentId: "outer" }));
    expect(boxes(board, ["frame"]).map((box) => box.id).sort()).toEqual(["a", "b"]);

    const placed = boxes(board, ["outer"]);
    expect(placed.map((box) => box.id).sort()).toEqual(["a", "b", "c"]);
    const inner = { left: -320, right: 320, top: -210, bottom: 210 };
    for (const box of placed) expect(cross(box, inner), box.id).toBe(box.id !== "c");
  });

  it("still refuses what cannot fit, and names the reason", () => {
    const many = Array.from({ length: 6 }, (_, index) => inside(`s${index}`, 0, 0));
    expect(() => planTidy(room(frame(), ...many), ["frame"], "auto")).toThrow(
      expect.objectContaining({ code: "TIDY_DOES_NOT_FIT" }),
    );
    const wall = widget("wall", "shape", { width: 600, height: 400, parentId: "frame", locked: true });
    expect(() => planTidy(room(frame(), inside("a", 0, 0), wall), ["frame"], "auto")).toThrow(
      expect.objectContaining({ code: "TIDY_BLOCKED" }),
    );
  });
});

describe("planTidy and the document", () => {
  it("writes nothing by itself, and one undo takes the applied plan back", () => {
    const board = room(widget("a", "sticky_note", { x: 500 }), widget("b", "sticky_note", { y: 700 }));
    board.undo.clear();
    const before = board.readWidgets();
    const { plan, allowedIds } = planTidy(board, ["a", "b"], "type");
    expect(board.readWidgets()).toEqual(before);

    const applied = applyAgentPlan(board, plan, { approved: true, allowedIds });
    expect(applied.movedIds.sort()).toEqual(["a", "b"]);
    expect(board.readWidgets().filter((item) => item.type === "frame")).toHaveLength(1);
    board.undoOnce();
    expect(board.readWidgets()).toEqual(before);
  });

  it("answers a selection over the ceiling with its own code", () => {
    const many = Array.from({ length: 51 }, (_, index) => widget(`s${index}`, "sticky_note", { x: index * 200 }));
    expect(() => planTidy(room(...many), many.map((item) => item.id), "grid")).toThrow(
      expect.objectContaining({ code: "TIDY_TOO_LARGE" }),
    );
  });
});
