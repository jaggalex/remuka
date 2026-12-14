import { expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { accentGeometry, hiddenWithEdges } from "./accentGeometry";

const box = { x: 0, y: 0, width: 500, height: 240 };
const note: Widget = {
  id: "note", type: "sticky_note", parentId: null, x: 80, y: 100, width: 120, height: 60, rotation: 90,
};
const shape: Widget = {...note, id: "shape", x: 400, type: "shape", shapeKind: "diamond"};
const edge: Widget = {
  id: "link", type: "connector", parentId: null, x: 80, y: 100, width: 1, height: 1,
  start: {item: "note"}, end: {item: "shape"},
};

it("keeps a single connection hidden while either end is hidden, preserving the room", () => {
  const hidden = new Set(["shape"]);
  const widgets = [note, shape, edge];
  expect([...hiddenWithEdges(widgets,hidden)]).toEqual(["shape","link"]);
  expect([...hidden]).toEqual(["shape"]);
  expect(hiddenWithEdges(widgets,new Set()).size).toBe(0);
  expect(widgets).toHaveLength(3);
});

it("computes region corners relative to the frame and handles a removed or moved widget", () => {
  expect(accentGeometry(null, [], box)).toBeNull();
  expect(accentGeometry({kind:"region",x:.25,y:.5,w:.5,h:.25}, [], {...box,x:100})?.points)
    .toEqual([{x:225,y:120},{x:475,y:120},{x:475,y:180},{x:225,y:180}]);
  const anchor = { kind:"widget" as const, widgetId: "note" };
  expect(accentGeometry(anchor, [], box)).toBeNull();
  expect(accentGeometry(anchor, [{...note,x:-1000}], box)).toBeNull();
  const corner = accentGeometry(anchor, [note], box)!.points[0]!;
  expect(corner.x).toBeCloseTo(110);
  expect(corner.y).toBeCloseTo(40);
});

it("uses the path of a connector and rejects a missing endpoint", () => {
  const anchor = { kind:"widget" as const, widgetId:"link" };
  expect(accentGeometry(anchor, [edge,note],box)).toBeNull();
  const geometry = accentGeometry(anchor, [edge,note,shape],box)!;
  expect(geometry.line).toBe(true);
  expect(geometry.points.at(-1)!.x).toBeGreaterThan(200);
});
