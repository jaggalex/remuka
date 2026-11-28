import { describe, expect, it } from "vitest";
import { worldToScreen } from "@remo/canvas";
import { isRotatable, type Widget } from "@remo/model";
import { HANDLE_GAP } from "./canvasGeometry";
import { edgeContinueTargets, noteBarTarget, type Frame } from "./floatingTargets";
import { frameCorners, rotationFrame, rotationHandle } from "./rotationGeometry";
import { DEFAULT_SETTINGS } from "./settings";

/**
 * The object bar never covers a control painted around the selection (T322).
 *
 * The areas are built here from the controls' own geometry — the edge "+" (ADR-195),
 * the rotation handle (ADR-271) and the resize corners (ADR-211) — not from the bar's
 * placement code, so the test does not grade the placement with its own arithmetic.
 * Rotation returned in T18 and moved the top "+" out by 24 px while the bar kept its
 * fixed 84 px reserve: the bar covered that "+" on every note and shape.
 */

interface Area { left: number; top: number; right: number; bottom: number }

const EDGE_HIT = 44;
const ROTATE_HIT = 12;
const CORNER_HIT = 10;
/** Painted heights from object-bars.css: shape 51 px, note 48 + 1.5 border, text 40. */
const BAR_HEIGHT: Record<string, number> = { shape: 51, note: 51, text: 40 };

function square(centre: { x: number; y: number }, half: number): Area {
  return { left: centre.x - half, top: centre.y - half, right: centre.x + half, bottom: centre.y + half };
}

function controlAreas(widget: Widget, frame: Frame): Area[] {
  const viewport = { x: 0, y: 0, width: frame.viewport.width, height: frame.viewport.height };
  const toScreen = (point: { x: number; y: number }) => worldToScreen(frame.camera, viewport, point);
  const areas: Area[] = [];
  if (widget.type === "sticky_note" || widget.type === "shape") {
    for (const target of edgeContinueTargets(widget, frame)) {
      areas.push({ left: target.left, top: target.top, right: target.left + EDGE_HIT, bottom: target.top + EDGE_HIT });
    }
  }
  const rotation = rotationFrame([widget])!;
  if (isRotatable(widget)) areas.push(square(toScreen(rotationHandle(rotation, frame.camera.zoom).point), ROTATE_HIT));
  for (const corner of frameCorners(rotation, HANDLE_GAP / frame.camera.zoom)) {
    areas.push(square(toScreen(corner), CORNER_HIT));
  }
  return areas;
}

function overlaps(a: Area, b: Area): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function circlesOverlap(a: Area, b: Area): boolean {
  return Math.hypot((a.left + a.right - b.left - b.right) / 2, (a.top + a.bottom - b.top - b.bottom) / 2)
    < (a.right - a.left + b.right - b.left) / 2;
}

function circleTouchesBox(circle: Area, box: Area): boolean {
  const x = (circle.left + circle.right) / 2;
  const y = (circle.top + circle.bottom) / 2;
  return Math.hypot(
    x - Math.max(box.left, Math.min(x, box.right)),
    y - Math.max(box.top, Math.min(y, box.bottom)),
  ) < (circle.right - circle.left) / 2;
}

const object = (type: Widget["type"], extra: Partial<Widget> = {}): Widget => ({
  id: type,
  type,
  parentId: null,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  style: {},
  ...extra,
});

const frameAt = (y: number, zoom = 1): Frame => ({
  camera: { x: 0, y, zoom },
  viewport: { width: 1440, height: 900 },
});

describe("the object bar and the controls around the selection", () => {
  const cases: Array<[string, Widget, Frame]> = [
    ["a note", object("sticky_note"), frameAt(0)],
    ["a shape", object("shape", { shapeKind: "rectangle" }), frameAt(0)],
    ["a free text", object("text"), frameAt(0)],
    ["a note turned 30°", object("sticky_note", { rotation: 30 }), frameAt(0)],
    ["a shape turned 90°", object("shape", { shapeKind: "rectangle", rotation: 90 }), frameAt(0)],
    ["a shape turned 180°", object("shape", { shapeKind: "rectangle", rotation: 180 }), frameAt(0)],
    ["a note at half zoom", object("sticky_note"), frameAt(0, 0.5)],
    ["a note near the top edge, bar below", object("sticky_note"), frameAt(380)],
    ["a shape near the top edge, bar below", object("shape", { shapeKind: "rectangle" }), frameAt(380)],
  ];

  for (const [name, widget, frame] of cases) {
    it(`does not cover a control of ${name}`, () => {
      const target = noteBarTarget({ widget, frame, settings: DEFAULT_SETTINGS, marks: null })!;
      const width = widget.type === "shape" ? 306 : widget.type === "sticky_note" ? 382 : 352;
      const bar: Area = {
        left: target.placement.left,
        top: target.placement.top,
        right: target.placement.left + width,
        bottom: target.placement.top + BAR_HEIGHT[target.kind]!,
      };
      const covered = controlAreas(widget, frame).filter((area) => overlaps(bar, area));
      expect(covered).toEqual([]);
      // And the bar stays on the canvas.
      expect(bar.top).toBeGreaterThanOrEqual(8);
      expect(bar.bottom).toBeLessThanOrEqual(frame.viewport.height - 8);
    });
  }

  for (const [width, height] of [[60, 60], [180, 170], [600, 400]] as const) {
    for (const zoom of [0.5, 1, 2]) {
      for (const rotation of [0, 45, 90, 180]) {
        it(`clears every hit area for ${width}×${height} at ${zoom} zoom and ${rotation}°`, () => {
          const note = object("sticky_note", { width, height, rotation });
          const viewport = { width: 1440, height: 900 };
          const edge = 70;
          const centres = [
            { x: edge, y: viewport.height / 2 },
            { x: viewport.width - edge, y: viewport.height / 2 },
            { x: viewport.width / 2, y: edge },
            { x: viewport.width / 2, y: viewport.height - edge },
          ];
          for (const centre of centres) {
            const frame = { viewport, camera: { zoom, x: (viewport.width / 2 - centre.x) / zoom, y: (viewport.height / 2 - centre.y) / zoom } };
            const areas = controlAreas(note, frame);
            const [pluses, handles] = [areas.slice(0, 4), areas.slice(4)];
            expect(pluses.some((a, i) => pluses.slice(i + 1).some((b) => overlaps(a, b)))).toBe(false);
            expect(handles.some((a, i) => handles.slice(i + 1).some((b) => circlesOverlap(a, b)))).toBe(false);
            expect(handles.some((handle) => pluses.some((plus) => circleTouchesBox(handle, plus)))).toBe(false);
            const { placement } = noteBarTarget({ widget: note, frame, settings: DEFAULT_SETTINGS, marks: null })!;
            const bar = { ...placement, right: placement.left + 382, bottom: placement.top + BAR_HEIGHT.note! };
            expect(bar.top).toBeGreaterThanOrEqual(8);
            expect(bar.bottom).toBeLessThanOrEqual(viewport.height - 8);
            expect(bar.right).toBeLessThanOrEqual(viewport.width - 8);
            expect(pluses.some((plus) => overlaps(bar, plus))).toBe(false);
            expect(handles.some((handle) => circleTouchesBox(handle, bar))).toBe(false);
          }
        });
      }
    }
  }
});
