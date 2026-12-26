import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import {
  CHIP_INSET,
  chipShapes,
  connectorLabelBoxes,
  intersects,
  labelWidth,
  pinBox,
  placeChip,
  placeChips,
  screenBox,
  votedObjects,
  FULL_CHIP_MIN,
  type Box,
  type PlacedChip,
} from "./chipPlacement";
import { reachOf } from "./voteReach";

/**
 * The counter's position is a rule, not a number that looked right once
 * (ADR-119.3, ADR-366 §5): same corner for every object, never outside the object, clear of
 * comment pins always and of labels and neighbours while there is a clear place.
 */
const viewport = { width: 1440, height: 900 };
const area: Box = { x: 72, y: 8, width: 1440 - 72 - 8, height: 900 - 16 };
const mouse = chipShapes({ votes: 3, running: true, touch: false, caption: "· yours" });
const finger = chipShapes({ votes: 3, running: true, touch: true, caption: "· yours" });

function objectAt(x: number, y: number, width = 168, height = 168): Box {
  return { x, y, width, height };
}

function place(object: Box, options: Partial<Parameters<typeof placeChip>[0]> = {}) {
  return placeChip({ object, area, shapes: mouse, blocked: [], covered: [], ...options });
}

function boxOf(chip: PlacedChip, shapes = mouse): Box {
  const shape = shapes.find((entry) => entry.form === chip.form)!;
  return { x: chip.right - shape.width, y: chip.bottom - shape.height, width: shape.width, height: shape.height };
}

function inside(inner: Box, outer: Box): boolean {
  const slack = 0.01;
  return inner.x >= outer.x - slack && inner.y >= outer.y - slack &&
    inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;
}

describe("chip placement", () => {
  it("pins the same corner of every object: 8 px inside the bottom-right", () => {
    for (const object of [objectAt(100, 100), objectAt(700, 400)]) {
      const chip = place(object)!;
      expect(chip.form).toBe("full");
      expect(chip.right).toBe(object.x + object.width - CHIP_INSET);
      expect(chip.bottom).toBe(object.y + object.height - CHIP_INSET);
    }
  });

  it.each([["a mouse", mouse], ["a finger", finger]] as const)(
    "never leaves its object from 10 % to 400 % with %s", (_name, shapes) => {
      for (let zoom = 0.1; zoom <= 4; zoom += 0.05) {
        for (const [width, height] of [[161, 185], [360, 120], [104, 104], [60, 400]] as const) {
          const object = objectAt(300, 200, width * zoom, height * zoom);
          const chip = place(object, { shapes });
          if (chip) expect(inside(boxOf(chip, shapes), object), `${width}×${height} at ${zoom}`).toBe(true);
          else expect(Math.min(object.width, object.height)).toBeLessThan(20.5);
        }
      }
    });

  it("stays on the visible part of an object that is half under the rail or the edge", () => {
    for (const object of [objectAt(20, 100), objectAt(-100, -40), objectAt(1400, 860), objectAt(1300, 300)]) {
      const chip = place(object);
      if (!chip) continue;
      expect(inside(boxOf(chip), object)).toBe(true);
      expect(inside(boxOf(chip), area)).toBe(true);
    }
    expect(place(objectAt(-140, 100)), "nothing to press under the rail").toBeNull();
  });

  it("slides left along the bottom edge instead of covering a connector label", () => {
    const object = objectAt(100, 100, 400, 168);
    const corner = place(object)!;
    const label: Box = { x: corner.right - 40, y: corner.bottom - 20, width: 40, height: 20 };

    const chip = place(object, { covered: [label] })!;

    expect(chip.form).toBe("full");
    expect(chip.bottom).toBe(corner.bottom);
    expect(intersects(boxOf(chip), label)).toBe(false);
  });

  it("keeps clear of a comment pin wherever the pin stands on the object", () => {
    const object = objectAt(300, 300, 84, 84);
    for (let x = 300; x <= 384; x += 6) {
      for (let y = 300; y <= 384; y += 6) {
        for (const shapes of [mouse, finger]) {
          const pin = pinBox({ x, y });
          const chip = place(object, { shapes, blocked: [pin] });
          expect(chip, `pin at ${x},${y}`).not.toBeNull();
          expect(intersects(boxOf(chip!, shapes), pin), `pin at ${x},${y}`).toBe(false);
        }
      }
    }
  });

  it("keeps the corner when neighbours leave no clear place, but never lies on a pin", () => {
    const object = objectAt(300, 300);
    const everywhere = objectAt(280, 280, 220, 220);
    expect(place(object, { covered: [everywhere] })!.right).toBe(place(object)!.right);
    expect(place(object, { covered: [everywhere], blocked: [objectAt(280, 280, 220, 220)] })).toBeNull();
  });
});

describe("chip forms (ADR-235, ADR-366)", () => {
  const form = (width: number, height: number, shapes = mouse) => place(objectAt(300, 300, width, height), { shapes })?.form;

  it("keeps the full counter where it takes at most half the object", () => {
    expect(form(320, 320)).toBe("full");
    expect(form(400, FULL_CHIP_MIN.height)).toBe("full");
    expect(form(400, FULL_CHIP_MIN.height - 1)).toBe("compact");
    expect(form(FULL_CHIP_MIN.width - 1, 400)).toBe("compact");
  });

  it("drops the words, then the button, then the number, as the object gets smaller", () => {
    // A 160-unit note at the fitted 37 %: about 59 px on screen.
    expect(form(59, 59)).toBe("compact");
    expect(form(40, 40)).toBe("count");
    expect(form(16, 16)).toBeUndefined();
  });

  it("gives a finger 44 px while the object has them, then the whole small counter", () => {
    expect(form(70, 60, finger)).toBe("compact");
    expect(form(59, 59, finger)).toBe("mini");
    const tall = place(objectAt(300, 300, 59, 59), { shapes: finger })!;
    expect(24 + Math.min(20, tall.above)).toBeGreaterThanOrEqual(43);
  });

  it.each([["a mouse", mouse], ["a finger", finger]] as const)(
    "can be voted for from 24 px on, by the number where the \"+\" has no room, with %s", (_name, shapes) => {
      for (let side = 20; side <= 64; side += 0.5) {
        const object = objectAt(300, 300, side, side);
        const chip = place(object, { shapes })!;
        expect(chip.form === "bare", `${side} px`).toBe(side < 24);
        if (chip.form === "bare") continue;
        const box = boxOf(chip, shapes);
        expect(Math.min(box.width, box.height), `${side} px`).toBeGreaterThanOrEqual(24);
        expect(inside(box, object), `${side} px`).toBe(true);
      }
    });

  it("says how a vote is given: by the +, by the number, or only from closer", () => {
    const at = (...sides: number[]) => sides.flatMap((side) => place(objectAt(300, 300, side, side)) ?? []);
    expect(reachOf(at(22, 30, 59), true)).toBe("plus");
    expect(reachOf(at(22, 30), true)).toBe("number");
    expect(reachOf(at(22), true)).toBe("far");
    expect(reachOf(at(12), true), "too small even for the number").toBe("far");
    expect(reachOf([], false), "nothing of the session on the screen").toBe("plus");
  });

  it("has the same form with and without my vote, and makes room for a long number", () => {
    const wide = chipShapes({ votes: 1234, running: true, touch: false, caption: "· yours" });
    expect(wide[0]!.width).toBeGreaterThan(mouse[0]!.width);
    expect(chipShapes({ votes: 3, running: true, touch: false, caption: "· yours" })).toEqual(mouse);
  });
});

describe("what lies above the voted objects", () => {
  const note = (id: string, x: number, y: number, more: Partial<Widget> = {}): Widget => ({
    id, type: "sticky_note", parentId: null, x, y, width: 160, height: 160, ...more,
  });

  const find = (ids: string[], widgets: Widget[]) => {
    const byId = new Map(widgets.map((widget) => [widget.id, widget]));
    return votedObjects(ids, widgets, (id) => byId.get(id));
  };

  it("takes what lies above the object, not what is under it, its section or a line", () => {
    const found = find(["a", "gone"], [
      note("section", 0, 0, { type: "frame", width: 2000, height: 2000, z: 9000 }),
      note("under", 100, 0, { z: 1 }),
      note("a", 0, 0, { z: 2 }),
      note("over", 0, 100, { z: 3 }),
      note("far", 700, 0, { z: 4 }),
      note("line", 0, 0, { type: "connector", z: 5 }),
    ]);
    expect([...found.keys()]).toEqual(["a"]);
    expect(found.get("a")!.above).toEqual([{ x: -80, y: 20, width: 160, height: 160 }]);
  });

  it("goes from the front to the back and leaves out an object hidden whole", () => {
    const found = find(["low", "hidden", "top", "seen"], [
      note("low", 0, 0, { z: 1 }), note("hidden", 500, 0, { z: 2, width: 40, height: 40 }),
      note("seen", 900, 0, { z: 3 }), note("text", 900, 0, { z: 4, type: "text", width: 400, height: 400 }),
      note("top", 520, 0, { z: 5 }),
    ]);
    expect([...found.keys()]).toEqual(["top", "seen", "low"]);
  });
});

describe("a pile of notes (ADR-366 §5)", () => {
  /** Notes put down one after another from the rail: each lies 24 or 40 px over the last. */
  const pile = (zoom: number, step: number, shapes: typeof mouse, pins: Box[] = []) => {
    const voted = new Map([4, 3, 2, 1, 0].map((at) => [`n${at}`, {
      box: objectAt(at * step, at * step, 160, 160),
      pile: "p",
      above: [4, 3, 2, 1].filter((over) => over > at).map((over) => objectAt(over * step, over * step, 160, 160)),
    }]));
    const onScreen = (box: Box) => screenBox({ ...box, x: box.x - 160, y: box.y - 160 }, { x: 0, y: 0, zoom }, viewport);
    const places = placeChips({ voted, area, blocked: pins, labels: [], onScreen, canvas: { x: 0, y: 0, ...viewport }, shapesOf: () => shapes });
    return [...voted].map(([id, { box, above }]) => ({
      object: onScreen(box), above: above.map(onScreen), place: places.get(id), chip: places.has(id) ? boxOf(places.get(id)!, shapes) : null,
    }));
  };

  for (const [name, shapes] of [["a mouse", mouse], ["a finger", finger]] as const) {
    it.each([40, 24])(`every note keeps a button that no other counter covers with ${name}, step %d`, (step) => {
      for (const zoom of step === 24 ? [0.5, 0.6, 0.8, 1, 1.4] : [0.4, 0.45, 0.5, 0.6, 0.8, 1, 1.4]) {
        const chips = pile(zoom, step, shapes);
        chips.forEach(({ object, place: at, chip }, index) => {
          expect(at?.form, `${zoom}`).toMatch(/full|compact|mini/);
          expect(inside(chip!, object), `${zoom}`).toBe(true);
          for (const other of chips.slice(index + 1)) expect(intersects(chip!, other.chip!), `${zoom}`).toBe(false);
        });
      }
    });
  }

  it("from further away the number is the button of a note whose + has no room", () => {
    for (const shapes of [mouse, finger]) {
      for (const [zoom, step] of [[0.3, 40], [0.35, 40], [0.4, 24], [0.45, 24]] as const) {
        const chips = pile(zoom, step, shapes);
        chips.forEach(({ object, place: at, chip }, index) => {
          expect(at && at.form !== "bare", `${zoom}, step ${step}`).toBe(true);
          expect(inside(chip!, object), `${zoom}, step ${step}`).toBe(true);
          for (const other of chips.slice(index + 1)) expect(intersects(chip!, other.chip!), `${zoom}, step ${step}`).toBe(false);
        });
      }
    }
  });

  it("a counter stands on the free strip of its own note as soon as the strip holds it", () => {
    for (const zoom of [0.6, 0.8, 1, 1.4]) {
      for (const { chip, above } of pile(zoom, 40, mouse)) {
        for (const over of above) {
          const width = Math.min(chip!.x + chip!.width, over.x + over.width) - Math.max(chip!.x, over.x);
          const height = Math.min(chip!.y + chip!.height, over.y + over.height) - Math.max(chip!.y, over.y);
          expect(Math.min(width, height), `${zoom}`).toBeLessThan(0.1);
        }
      }
    }
  });

  it("the front note keeps its corner whatever lies under it", () => {
    const [front] = pile(1, 40, mouse);
    expect(front!.place).toMatchObject({ form: "full", right: front!.object.x + 160 - CHIP_INSET, bottom: front!.object.y + 160 - CHIP_INSET });
  });

  it("a target stops at the counter above it", () => {
    for (const [index, { chip, place: at }] of pile(0.5, 40, finger).entries()) {
      if (at!.form !== "mini") continue;
      const target = { ...chip!, y: chip!.y - at!.above, height: chip!.height + at!.above };
      pile(0.5, 40, finger).forEach((other, place) => {
        if (place !== index) expect(intersects(target, other.chip!)).toBe(false);
      });
    }
  });
});

describe("screen projection", () => {
  it("follows the camera: the same world box lands elsewhere after a pan or zoom", () => {
    const box = { x: 100, y: 50, width: 200, height: 100 };
    const at = screenBox(box, { x: 0, y: 0, zoom: 1 }, viewport);
    expect(at).toEqual({ x: 820, y: 500, width: 200, height: 100 });

    const panned = screenBox(box, { x: 100, y: 50, zoom: 2 }, viewport);
    expect(panned).toEqual({ x: 720, y: 450, width: 400, height: 200 });
  });
});

describe("connector label width", () => {
  it("grows with the text and never passes the painter's truncation", () => {
    const plain = labelWidth("тест", 13, "Inter");
    const longer = labelWidth("тест вдвое длиннее", 13, "Inter");
    const huge = labelWidth("x".repeat(400), 13, "Inter");

    expect(plain).toBeGreaterThan(0);
    expect(longer).toBeGreaterThan(plain);
    expect(huge).toBeLessThan(260 + 13 * 0.92 + 1);
  });
});

describe("connector label boxes", () => {
  const note = (id: string, x: number, y: number): Widget => ({
    id,
    type: "sticky_note",
    parentId: null,
    x,
    y,
    width: 160,
    height: 160,
  });
  const widgets: Widget[] = [
    note("a", 100, 100),
    note("b", 500, 100),
    {
      id: "line",
      type: "connector",
      parentId: null,
      x: 300,
      y: 100,
      width: 400,
      height: 0,
      content: "тест",
      start: { item: "a" },
      end: { item: "b" },
    },
  ];
  const resolve = (id: string) => widgets.find((widget) => widget.id === id);

  it("puts the label where the painter draws it — on the line, not on an endpoint", () => {
    const boxes = connectorLabelBoxes({ widgets, resolve, stubs: {}, fontFamily: "Inter" });

    expect(boxes).toHaveLength(1);
    const box = boxes[0]!;
    // The line runs from the left note's right side to the right note's left side, and
    // the label sits on its middle.
    expect(box.x + box.width / 2).toBeCloseTo(300, 0);
    expect(box.y + box.height / 2).toBeCloseTo(100, 0);
    expect(box.width).toBeGreaterThan(labelWidth("тест", 13, "Inter") - 1);
  });

  it("ignores lines without text, and lines whose endpoints are gone", () => {
    const bare = [{ ...widgets[2]!, content: "" }];
    expect(connectorLabelBoxes({ widgets: bare, resolve, stubs: {}, fontFamily: "Inter" })).toEqual([]);
    expect(
      connectorLabelBoxes({
        widgets: [widgets[2]!],
        resolve: () => undefined,
        stubs: {},
        fontFamily: "Inter",
      }),
    ).toEqual([]);
  });
});
