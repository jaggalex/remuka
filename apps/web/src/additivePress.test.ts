import type { KanbanLayout } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { describe, expect, it, vi } from "vitest";
import type { GestureEnv } from "./gestureEnv";
import { doubleClick } from "./gestureDoubleClick";
import { pointerDown } from "./gesturePointerDown";
import { pointerMove } from "./gesturePointerMove";
import { pointerUp } from "./gesturePointerUp";
import { lineUnder } from "./hitTolerance";
import { objectIdsAt } from "./multiSelect";
import { DEFAULT_SETTINGS } from "./settings";
import { createTouchPress } from "./touchPress";

const box = (id: string, x: number, extra: Partial<Widget> = {}): Widget => ({
  id, type: "sticky_note", parentId: null, x, y: 0, width: 100, height: 100, ...extra,
});
const line = (id: string, from: string, to: string, extra: Partial<Widget> = {}): Widget => box(id, 0, {
  type: "connector", routing: "straight",
  start: { item: from, side: "right" }, end: { item: to, side: "left" }, ...extra,
});
/** a —ab— b —bc— c on a section, and a kanban with two cards further to the right. */
const WIDGETS = [
  box("frame", 300, { type: "frame", width: 1200, height: 600 }),
  box("a", 0, { parentId: "frame" }), box("b", 300, { parentId: "frame" }), box("c", 600, { parentId: "frame" }),
  line("ab", "a", "b"), line("bc", "b", "c", { locked: true }),
  box("k", 2000, { type: "kanban", width: 600, height: 400 }),
  box("one", 0, { type: "card", parentId: "k" }), box("two", 0, { type: "card", parentId: "k" }),
];
const LAYOUT = {
  left: 1700, top: -200, width: 600, height: 400, headerHeight: 40, laneStrip: 0, padding: 0, columns: [], lanes: [],
  placements: [{ cardId: "one", x: 1850, y: 0, width: 200, height: 60 }, { cardId: "two", x: 2150, y: 0, width: 200, height: 60 }],
} as unknown as KanbanLayout;
const AB = { x: 100, y: 0 };
const BC = { x: 500, y: 0 };
const ONE = { x: 1850, y: 0 };
const TWO = { x: 2150, y: 0 };

type Keys = Partial<Record<"shiftKey" | "ctrlKey" | "metaKey", boolean>>;

function board(selected: string[], extra: Record<string, unknown> = {}) {
  const ref = <T,>(current: T | null = null) => ({ current });
  const known: Record<string, unknown> = {
    widgets: WIDGETS, selectedIds: selected, layouts: new Map([["k", LAYOUT]]), readOnly: false, creationTool: null,
    camera: { x: 0, y: 0, zoom: 1 }, settings: DEFAULT_SETTINGS,
    toWorld: (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY }),
    worldToScreenPoint: (point: { x: number; y: number }) => point,
    widgetById: (id: string) => WIDGETS.find((widget) => widget.id === id),
    isCardOfKanban: (widget: Widget) => widget.type === "card", connectorLabelAt: () => null,
    dragRef: ref(), marqueeRef: ref(), connectPendingRef: ref(), anchorPressRef: ref(), connectDraftRef: ref(),
    cardPreviewRef: ref(), dragDeltaRef: ref(), togglePressRef: ref(), previewLive: ref(new Map()),
    onSelect: (ids: string[]) => { known.selectedIds = ids; },
    alignmentTargets: () => [], onMoveCard: vi.fn(), onMoveMany: vi.fn(), onCreateConnected: vi.fn(),
    beginWidgetDrag: (ids: string[], start: unknown) => {
      if (ids.length) known.dragRef = Object.assign(known.dragRef as object, {
        current: { mode: "widget", origins: ids.map((id) => ({ id, x: 0, y: 0 })), start, box: { x: 0, y: 0, width: 1, height: 1 } },
      });
    },
    ...extra,
  };
  const env = new Proxy(known, { get: (all, key: string) => (key in all ? all[key] : vi.fn()) }) as unknown as GestureEnv;
  const at = (point: { x: number; y: number }, keys: Keys) => ({
    clientX: point.x, clientY: point.y, pointerType: "mouse", pointerId: 1, button: 0, preventDefault: vi.fn(),
    shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...keys, target: { setPointerCapture: vi.fn() },
  }) as unknown as React.PointerEvent<HTMLElement>;
  return {
    env,
    known,
    selected: () => known.selectedIds,
    press(point: { x: number; y: number }, keys: Keys = {}) {
      const event = at(point, keys);
      pointerDown(env, event);
      return event.target as unknown as { setPointerCapture: ReturnType<typeof vi.fn> };
    },
    move: (point: { x: number; y: number }, keys: Keys = {}) => pointerMove(env, at(point, keys)),
    click(point: { x: number; y: number }, keys: Keys = {}) {
      this.press(point, keys);
      pointerUp(env);
      return known.selectedIds;
    },
  };
}

describe.each([["Shift", { shiftKey: true }], ["Ctrl", { ctrlKey: true }], ["⌘", { metaKey: true }]] as const)(
  "a click with %s adds to the selection and takes out of it (ADR-372)", (_name, keys) => {
    it("a line, a locked line, an object and a card", () => {
      const room = board(["a"]);
      expect(room.click(AB, keys)).toEqual(["a", "ab"]);
      expect(room.click(BC, keys)).toEqual(["a", "ab", "bc"]);
      expect(room.click({ x: 300, y: 20 }, keys)).toEqual(["a", "ab", "bc", "b"]);
      expect(room.click(TWO, keys)).toEqual(["a", "ab", "bc", "b", "two"]);
      expect(room.click(AB, keys)).toEqual(["a", "bc", "b", "two"]);
      expect(room.click(TWO, keys)).toEqual(["a", "bc", "b"]);
      expect(room.known.onMoveCard).not.toHaveBeenCalled();
      expect(room.click(TWO)).toEqual(["two"]);
      expect(room.click(AB)).toEqual(["ab"]);
    });

    it("the only chosen line, also by the handle in its middle; and what lies under its end", () => {
      expect(board(["ab"]).click({ x: 150, y: 0 }, keys)).toEqual([]);
      expect(board(["ab"]).click({ x: 253, y: 0 }, keys)).toEqual(["ab", "b"]);
      // 10 px off the axis the handle still answers, and the section around it is not chosen.
      expect(board(["ab"]).click({ x: 150, y: 10 }, keys)).toEqual([]);
    });

    it("a line by its label", () => {
      const room = board(["a"], { connectorLabelAt: () => "ab" });
      expect(room.click({ x: 150, y: -30 }, keys)).toEqual(["a", "ab"]);
      expect(room.click({ x: 150, y: -30 }, keys)).toEqual(["a"]);
    });

    it("a card under a connector point of the chosen one, without growing a copy", () => {
      const room = board(["one"]);
      expect(room.click({ x: 2055, y: 0 }, keys)).toEqual(["one", "two"]);
      expect(room.click({ x: 1850, y: 0 }, keys)).toEqual(["two"]);
      expect(room.known.onCreateConnected).not.toHaveBeenCalled();
    });

    it("for a reader too, and an empty place loses nothing", () => {
      const room = board(["a"], { readOnly: true });
      expect(room.click(AB, keys)).toEqual(["a", "ab"]);
      expect(room.click(ONE, keys)).toEqual(["a", "ab", "one"]);
      expect(room.click({ x: 300, y: 20 }, keys)).toEqual(["a", "ab", "one", "b"]);
      expect(room.click({ x: 0, y: 900 }, keys)).toEqual(["a", "ab", "one", "b"]);
      expect(room.click({ x: 0, y: 900 })).toEqual([]);
    });
  });

/** The label of `ab` is painted at (150, -30); a sticker of another room layer may lie on it. */
const LABEL = { x: 150, y: -30 };
const labelled = (cover: Partial<Widget>) => {
  const widgets = [...WIDGETS, box("over", 150, { y: -30, width: 60, height: 40, ...cover })];
  return {
    widgets, widgetById: (id: string) => widgets.find((widget) => widget.id === id),
    connectorLabelAt: (at: { x: number; y: number }) => (Math.hypot(at.x - LABEL.x, at.y - LABEL.y) < 20 ? "ab" : null),
  };
};

describe("a label of a line obeys the painted order (ADR-372 §4)", () => {
  it("gives way to the object that covers it, for every way to choose", () => {
    const room = board([], labelled({}));
    expect(lineUnder(room.env, LABEL, "mouse", room.env.widgetById("over")!)).toBeNull();
    expect(objectIdsAt(room.env, { clientX: LABEL.x, clientY: LABEL.y })).toEqual(["over"]);
    expect(room.click(LABEL)).toEqual(["over"]);
    expect(room.click(LABEL, { ctrlKey: true })).toEqual([]);
    // The label of the chosen line is out of sight too.
    const chosen = board(["ab"], labelled({ y: -10, height: 80 }));
    chosen.press(LABEL);
    expect(chosen.selected()).toEqual(["over"]);
    expect(chosen.env.dragRef.current?.mode).toBe("widget");
  });

  it("is still pulled where it shows: over a section, a kanban and an object below the line", () => {
    for (const cover of [{ z: 1 }, { type: "kanban" }, { type: "frame" }] as Partial<Widget>[]) {
      const room = board([], labelled(cover));
      room.press(LABEL);
      expect(room.selected()).toEqual(["ab"]);
      expect(room.env.dragRef.current).toMatchObject({ mode: "connector", handle: "label", id: "ab" });
    }
  });
});

describe("a waiting click ends with its press (ADR-372 §2)", () => {
  it.each([["a reader", ["a"], { x: 300, y: 20 }, { readOnly: true }],
    ["a locked label", ["a"], BC, { connectorLabelAt: () => "bc" }]] as const)(
    "%s: the release comes back from outside the canvas", (_name, chosen, at, extra) => {
      const room = board([...chosen], extra);
      const target = room.press(at, { ctrlKey: true });
      expect(room.env.togglePressRef.current).not.toBeNull();
      expect(target.setPointerCapture).toHaveBeenCalledWith(1);
    });

  it.each([["an object", { x: 300, y: 20 }], ["a line", AB], ["a card", TWO], ["a kanban", { x: 2250, y: -180 }]])(
    "Escape leaves the selection it made: %s", (_name, at) => {
      const room = board(["a"]);
      const machine = createTouchPress({ down: pointerDown, move: pointerMove, up: pointerUp, cancel: vi.fn() })(room.env);
      room.press(at, { ctrlKey: true });
      machine.onEscape();
      room.known.selectedIds = [];
      room.move({ x: at.x + 40, y: at.y }, { ctrlKey: true });
      pointerUp(room.env);
      expect(room.selected()).toEqual([]);
      expect(room.known.onMoveMany).not.toHaveBeenCalled();
      expect(room.known.onMoveCard).not.toHaveBeenCalled();
    });

  it("Escape leaves a plain drag alone", () => {
    const room = board([]);
    const machine = createTouchPress({ down: pointerDown, move: pointerMove, up: pointerUp, cancel: vi.fn() })(room.env);
    room.press({ x: 300, y: 20 });
    machine.onEscape();
    expect(room.env.dragRef.current?.mode).toBe("widget");
  });
});

describe("the header of a kanban (ADR-372 §1)", () => {
  const HEADER = { x: 2250, y: -180 };
  const TITLE = { x: 1740, y: -180 };
  const titled = () => ({ layouts: new Map([["k", { ...LAYOUT, columns: [{ id: "todo", title: "To do", left: 1700, width: 300, centerX: 1850, count: 0 }] } as unknown as KanbanLayout]]) });

  it.each([{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }])("adds the kanban and takes it out: %o", (keys) => {
    for (const at of [HEADER, TITLE]) {
      const room = board(["a"], titled());
      expect(room.click(at, keys)).toEqual(["a", "k"]);
      expect(room.click(at, keys)).toEqual(["a"]);
      expect(room.click(at)).toEqual(["k"]);
    }
  });

  it("still pulls the kanban by the band and the column by its title", () => {
    for (const [at, mode] of [[HEADER, "widget"], [TITLE, "kanbanAxis"]] as const) {
      const room = board(["a"], titled());
      room.press(at, { shiftKey: true });
      room.move({ x: at.x + 40, y: at.y }, { shiftKey: true });
      expect(room.selected()).toEqual(["k"]);
      expect(room.env.dragRef.current?.mode).toBe(mode);
    }
  });

  it("a double click with the key opens a card and a title, and leaves them chosen", () => {
    for (const [at, id] of [[ONE, "one"], [HEADER, "k"], [TITLE, "k"]] as const) {
      const room = board([], titled());
      room.click(at, { shiftKey: true });
      room.click(at, { shiftKey: true });
      expect(room.selected()).toEqual([]);
      doubleClick(room.env, { clientX: at.x, clientY: at.y } as React.MouseEvent<HTMLElement>);
      expect(room.selected()).toEqual([id]);
    }
  });
});

describe("a press with the key that turns into a drag (ADR-372)", () => {
  it("pulls the card alone", () => {
    const room = board(["a"]);
    room.press(ONE, { shiftKey: true });
    room.move({ x: ONE.x + 3, y: 0 }, { shiftKey: true });
    expect(room.selected()).toEqual(["a"]);
    room.move({ x: ONE.x + 40, y: 0 }, { shiftKey: true });
    expect(room.selected()).toEqual(["one"]);
    expect(room.env.dragRef.current?.mode).toBe("card");
  });

  it("moves the chosen objects without the magnet: Ctrl on a chosen one does not drop it", () => {
    const room = board(["a", "b"]);
    room.press({ x: 0, y: 20 }, { ctrlKey: true });
    room.move({ x: 60, y: 20 }, { ctrlKey: true });
    expect(room.selected()).toEqual(["a", "b"]);
    pointerUp(room.env);
    expect(room.known.onMoveMany).toHaveBeenCalledWith([{ id: "a", x: 60, y: 0 }, { id: "b", x: 60, y: 0 }]);
    expect(room.selected()).toEqual(["a", "b"]);
  });

  it("chooses nothing at the release when the press opened a menu (Control-click on a Mac)", () => {
    const room = board(["a", "b"]);
    const machine = createTouchPress({ down: pointerDown, move: pointerMove, up: pointerUp, cancel: vi.fn() })(room.env);
    room.press({ x: 0, y: 20 }, { ctrlKey: true });
    machine.dropTouch();
    pointerUp(room.env);
    expect(room.selected()).toEqual(["a", "b"]);
  });
});
