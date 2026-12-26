import type { Widget } from "@remo/model";
import { describe, expect, it, vi } from "vitest";
import { continueCardAt } from "./continueCard";
import type { GestureEnv } from "./gestureEnv";
import { pointerDown } from "./gesturePointerDown";
import { PORT_DOT, hitTolerance, lineAt, middleOfSmall, portReach, type HitZone } from "./hitTolerance";
import { areaAt } from "./selection-ui/placement";

const box = (id: string, x: number, y: number, size: number, extra: Partial<Widget> = {}): Widget =>
  ({ id, type: "shape", parentId: null, x, y, width: size, height: size, ...extra }) as Widget;

/** What the machine starts for a press at a world point. */
function pressed(widgets: Widget[], selectedIds: string[], world: { x: number; y: number }, zoom: number, pointerType: string, finger?: "tap" | "drag") {
  const dragRef = { current: null as null | { mode: string } };
  const onSelect = vi.fn();
  const known: Record<string, unknown> = {
    camera: { x: 0, y: 0, zoom }, widgets, selectedIds, layouts: new Map(), creationTool: null, readOnly: false,
    settings: { connectors: { stubMax: 1, stubRatio: 1 }, text: { fontFamily: "sans" }, notes: { fontCap: 24 } },
    dragRef, marqueeRef: { current: null }, connectPendingRef: { current: null }, anchorPressRef: { current: null },
    connectDraftRef: { current: null }, cardPreviewRef: { current: null },
    connectorLabelAt: () => null, isCardOfKanban: () => false,
    widgetById: (id: string) => widgets.find((entry) => entry.id === id),
    toWorld: () => world, worldToScreenPoint: (at: { x: number; y: number }) => ({ x: at.x * zoom, y: at.y * zoom }),
    beginWidgetDrag: (id: string) => { dragRef.current = { mode: `move ${id}` }; },
    onSelect,
  };
  const env = new Proxy(known, { get: (all, key: string) => (key in all ? all[key] : vi.fn()) });
  pointerDown(env as unknown as GestureEnv, {
    clientX: world.x * zoom, clientY: world.y * zoom, pointerType, pointerId: 1, button: 0,
    currentTarget: { setPointerCapture: vi.fn() }, target: { setPointerCapture: vi.fn() },
  } as unknown as React.PointerEvent<HTMLElement>, finger);
  return { mode: dragRef.current?.mode ?? null, selected: onSelect.mock.lastCall?.[0] as string[] | undefined };
}

describe("the distance a pointer may miss a target by (ADR-365)", () => {
  const table: [HitZone, number, number, number][] = [
    ["line", 8, 12, 22], ["label", 0, 12, 22], ["lineHandle", 12, 16, 22], ["corner", 10, 14, 22],
    ["rotate", 12, 16, 22], ["port", 14, 16, 22], ["axis", 4, 8, 22],
  ];
  it.each(table)("%s: mouse %i, pen %i, finger %i", (zone, mouse, pen, touch) => {
    expect(["mouse", "pen", "touch"].map((type) => hitTolerance(zone, type))).toEqual([mouse, pen, touch]);
    // A device that names no pointer is treated as a precise one.
    expect(hitTolerance(zone, "")).toBe(mouse);
  });
});

const ZOOMS = [0.1, 0.4, 1, 4];

describe.each(ZOOMS)("who gets the press at zoom %f", (zoom) => {
  const px = (value: number) => value / zoom;
  /** An object of this many screen pixels; its corner handle is 7 px outside. */
  const object = (size: number) => box("a", 0, 0, px(size));
  const beside = (size: number, off: number) => ({ x: px(size / 2 + 7) + px(off), y: px(size / 2 + 7) });

  it("gives a corner to each pointer at its own distance", () => {
    for (const [type, reach] of [["mouse", 10], ["pen", 14], ["touch", 22]] as const) {
      const finger = type === "touch" ? "drag" : undefined;
      // Up from the corner, away from the round handle below it.
      const at = (off: number) => ({ x: px(150 + 7), y: -px(150 + 7) - px(off) });
      expect(pressed([object(300)], ["a"], at(reach - 0.5), zoom, type, finger).mode, type).toBe("resize");
      expect(pressed([object(300)], ["a"], at(reach + 0.5), zoom, type, finger).mode, type).not.toBe("resize");
    }
  });

  it.each([24, 32, 48])("moves a %i px object by its middle", (size) => {
    for (const type of ["mouse", "pen", "touch"]) {
      expect(pressed([object(size)], ["a"], { x: 0, y: 0 }, zoom, type, type === "touch" ? "drag" : undefined).mode, type)
        .toMatch(/^move/);
    }
  });

  it("takes the closest of a corner and the round handle", () => {
    expect(pressed([object(200)], ["a"], beside(200, 0), zoom, "touch", "drag").mode).toBe("resize");
    const round = { x: px(100 + 26), y: px(100 + 26) };
    expect(pressed([object(200)], ["a"], round, zoom, "touch", "drag").mode).toBe("rotate");
  });

  it("chooses a small neighbour under a handle with a tap, and turns by the same handle when it is pulled", () => {
    const size = 32;
    const neighbour = box("b", px(16 + 26), px(16 + 26), px(size));
    const at = { x: neighbour.x, y: neighbour.y };
    const board = [object(size), neighbour];
    expect(pressed(board, ["a"], at, zoom, "touch", "tap").selected).toEqual(["b"]);
    expect(pressed(board, ["a"], at, zoom, "touch", "drag").mode).toBe("rotate");
  });

  it.each([
    ["text", 96, 24], ["text", 72, 24], ["text", 50, 10], ["card", 60, 25], ["image", 72, 24], ["stamp", 24, 24],
  ] as const)("moves a flat %s of %i×%i px by its body instead of drawing a line from beside it", (type, width, height) => {
    const flat = box("flat", 0, 0, 0, { type, width: px(width), height: px(height) } as Partial<Widget>);
    for (const [pointer, finger] of [["touch", "drag"], ["pen", undefined]] as const) {
      for (const y of [0, height / 4]) {
        expect(pressed([flat], ["flat"], { x: 0, y: px(y) }, zoom, pointer, finger).mode, `${pointer} at ${y}`).toBe(`move flat`);
      }
      // The point itself is 9 px outside, and there the whole distance counts.
      if (type === "text" && width > 90) {
        expect(pressed([flat], ["flat"], { x: 0, y: px(height / 2 + 9 + 14) }, zoom, pointer, finger).mode).toBe("connect");
      }
    }
  });

  it("leaves the connector points of a flat text to a mouse as they were", () => {
    const flat = box("text", 0, 0, 0, { type: "text", width: px(96), height: px(24) } as Partial<Widget>);
    expect(pressed([flat], ["text"], { x: 0, y: px(8) }, zoom, "mouse").mode).toBe("connect");
  });

  it("does not count the section an object stands in as a neighbour", () => {
    const frame = box("f", 0, 0, px(60), { type: "frame" });
    const inside = { ...object(30), parentId: "f" };
    // Within the middle of the small section, and in the finger's part of the corner zone.
    const at = { x: px(15 + 7 - 12), y: px(15 + 7) };
    expect(middleOfSmall(frame, at, zoom)).toBe(false);
    expect(pressed([frame, inside], ["a"], { x: px(15 - 1), y: px(15 - 1) }, zoom, "touch", "drag").mode).toBe("resize");
  });

  it("takes a line from beside it only where nothing else lies", () => {
    const ends = [box("s", -px(300), 0, px(100)), box("e", px(300), 0, px(100))];
    const line = { id: "l", type: "connector", parentId: null, x: 0, y: 0, width: 0, height: 0,
      start: { item: "s", side: "right" }, end: { item: "e", side: "left" } } as unknown as Widget;
    const board = (widgets: Widget[]) => ({
      widgets, layouts: new Map(), isCardOfKanban: () => false, widgetById: (id: string) => ends.find((entry) => entry.id === id),
    });
    const at = (off: number) => ({ x: 0, y: px(off) });
    const found = (type: string, off: number, hit: Widget | null = null) =>
      lineAt(board([...ends, line]), at(off), zoom, type, hit, {})?.id ?? null;
    for (const [type, reach] of [["mouse", 8], ["pen", 12], ["touch", 22]] as const) {
      expect(found(type, reach - 0.5), type).toBe("l");
      expect(found(type, reach + 0.5), type).toBeNull();
    }
    expect(found("touch", 15, box("n", 0, 0, px(100))), "an object under the finger").toBeNull();
    expect(found("touch", 15, box("f", 0, 0, px(60), { type: "frame" })), "a small section").toBeNull();
  });
});

describe("how far a connector point answers (ADR-365 §4)", () => {
  it.each([
    [undefined, 14, 16, 22], ["own", 14, 0, 0], ["next", PORT_DOT, PORT_DOT, PORT_DOT],
  ])("with %s under the pointer", (under, mouse, pen, touch) => {
    expect(portReach(under, "own", "mouse", false)).toBe(mouse);
    expect(portReach(under, "own", "pen", false)).toBe(pen);
    expect(portReach(under, "own", "touch", false)).toBe(touch);
  });
});

describe("the card beside a + (ADR-365 §5)", () => {
  const size = { width: 240, height: 130 };
  const screens = [[360, 640], [390, 844], [844, 390], [712, 1138], [820, 1180], [1180, 820]] as const;
  it.each(screens)("leaves the + free and stays on a %i×%i screen", (width, height) => {
    for (let left = 0; left <= width - 44; left += 35) {
      for (let top = 0; top <= height - 44; top += 35) {
        const at = continueCardAt(areaAt(left, top, 44, 44), size, { width, height });
        const card = areaAt(at.left, at.top, size.width, size.height);
        expect(card.left >= left + 44 || card.right <= left || card.top >= top + 44 || card.bottom <= top, `${left},${top}`).toBe(true);
        expect(card.left >= 0 && card.top >= 0 && card.right <= width && card.bottom <= height, `${left},${top}`).toBe(true);
      }
    }
  });

  it("goes to the side that covers the open panels least", () => {
    const viewport = { width: 820, height: 1100 };
    const plus = areaAt(400, 500, 44, 44);
    expect(continueCardAt(plus, size, viewport).left).toBeGreaterThan(444);
    const bar = areaAt(440, 480, 300, 60);
    expect(continueCardAt(plus, size, viewport, [bar]).top).toBeGreaterThanOrEqual(544);
  });
});
