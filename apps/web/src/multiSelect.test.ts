import { afterEach, describe, expect, it, vi } from "vitest";
import type { Widget } from "@remo/model";
import type { GestureEnv } from "./gestureEnv";
import { pointerDown } from "./gesturePointerDown";
import { pointerMove } from "./gesturePointerMove";
import { pointerCancel } from "./gesturePointerUp";
import { moreBarTarget } from "./floatingTargets";
import { multiSelecting, startMultiSelect, stopMultiSelect, toggled } from "./multiSelect";
import { DEFAULT_SETTINGS } from "./settings";
import { clearTableCellSelection, setTableCellSelection, tableCellSelection } from "./tableCellSelection";
import { createTouchPress } from "./touchPress";

const at = (x: number, y: number, pointerType = "touch") =>
  ({ clientX: x, clientY: y, pointerType, pointerId: 1, button: 0, target: {}, preventDefault: () => undefined }) as unknown as
    React.PointerEvent<HTMLElement>;

const box = (id: string, x: number, extra: Partial<Widget> = {}): Widget => ({
  id, type: "sticky_note", parentId: null, x, y: 0, width: 100, height: 100, ...extra,
});

/** Only what the two phases under test read; anything else they touched would throw. */
function envWith(widgets: Widget[], selectedIds: string[]) {
  const dragRef = { current: null as { mode: string } | null };
  const env = {
    widgets, selectedIds, dragRef, layouts: new Map(), readOnly: false, creationTool: null,
    camera: { x: 0, y: 0, zoom: 1 }, settings: DEFAULT_SETTINGS,
    toWorld: (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY }),
    worldToScreenPoint: (point: { x: number; y: number }) => point,
    widgetById: (id: string) => widgets.find((widget) => widget.id === id),
    isCardOfKanban: () => false, connectorLabelAt: () => null,
    connectPendingRef: { current: null }, togglePressRef: { current: null },
    onSelect: vi.fn(), beginWidgetDrag: vi.fn(), setCursor: vi.fn(), publishCursor: vi.fn(),
    connectDraftRef: { current: null }, marqueeRef: { current: null }, setMarquee: vi.fn(), setConnectPending: vi.fn(),
    setConnectDraft: vi.fn(), setRotationHover: vi.fn(), setTableHover: vi.fn(), setTableRefused: vi.fn(),
  };
  return env as typeof env & GestureEnv;
}

afterEach(() => {
  stopMultiSelect();
  clearTableCellSelection();
});

describe("choosing several objects (ADR-364 §4)", () => {
  it("adds and removes whole groups, and a tap past everything ends with nothing", () => {
    expect(toggled(["a"], ["b", "c"])).toEqual(["a", "b", "c"]);
    expect(toggled(["a", "b", "c"], ["b", "c"])).toEqual(["a"]);
    expect(toggled(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
    expect(toggled(["a", "b"], [])).toEqual([]);
  });

  it("toggles on a tap, carries the chosen objects, and pans from anywhere else", () => {
    startMultiSelect();
    const widgets = [box("a", 0), box("b", 200), box("c", 400)];
    const env = envWith(widgets, ["a", "b"]);
    pointerDown(env, at(400, 0), "tap");
    expect(env.onSelect).toHaveBeenLastCalledWith(["a", "b", "c"]);
    pointerDown(env, at(0, 0), "tap");
    expect(env.onSelect).toHaveBeenLastCalledWith(["b"]);

    pointerDown(env, at(200, 0), "drag");
    expect(env.beginWidgetDrag).toHaveBeenCalledWith(["a", "b"], { x: 200, y: 0 });
    pointerDown(env, at(400, 0), "drag");
    expect(env.dragRef.current?.mode).toBe("pan");
  });

  it("reads a mouse like a finger only while it is on", () => {
    const machine = { down: vi.fn(), move: vi.fn(), up: vi.fn(), cancel: vi.fn() };
    const touch = createTouchPress(machine)({ selectedIds: [] } as unknown as GestureEnv);
    startMultiSelect();
    expect(multiSelecting()).toBe(true);
    touch.onPointerDown(at(5, 5, "mouse"));
    expect(machine.down).not.toHaveBeenCalled();
    touch.onPointerUp();
    expect(machine.down.mock.calls[0]![2]).toBe("tap");
    stopMultiSelect();
    touch.onPointerDown(at(5, 5, "mouse"));
    expect(machine.down).toHaveBeenCalledTimes(2);
  });
});

describe("a range of cells under one finger (ADR-364 §3)", () => {
  const table: Widget = {
    ...box("t", 0), type: "frame", width: 600, height: 400,
    layout: {
      kind: "table",
      columns: [{ id: "c1", title: "1" }, { id: "c2", title: "2" }, { id: "c3", title: "3" }],
      rows: [{ id: "r1", title: "1" }, { id: "r2", title: "2" }],
    },
  } as unknown as Widget;
  /** Every point of the board that belongs to this cell, by looking for it. */
  const pointIn = (env: GestureEnv, columnId: string, rowId: string) => {
    for (let y = -400; y <= 400; y += 10) {
      for (let x = -600; x <= 600; x += 10) {
        clearTableCellSelection();
        pointerDown(env, at(x, y), "tap");
        const hit = tableCellSelection();
        if (hit?.focus.columnId === columnId && hit.focus.rowId === rowId) return { x, y };
      }
    }
    throw new Error(`no point in ${columnId}/${rowId}`);
  };

  it("stretches from a chosen cell, pans from another, and comes back when cancelled", () => {
    const env = envWith([table], ["t"]);
    const from = pointIn(env, "c1", "r1");
    const to = pointIn(env, "c3", "r2");
    const chosen = { frameId: "t", anchor: { rowId: "r1", columnId: "c1" }, focus: { rowId: "r1", columnId: "c1" } };

    setTableCellSelection(chosen);
    pointerDown(env, at(to.x, to.y), "drag");
    expect(env.dragRef.current?.mode).toBe("pan");
    expect(tableCellSelection()).toEqual(chosen);

    pointerDown(env, at(from.x, from.y), "drag");
    expect(env.dragRef.current?.mode).toBe("cellRange");
    pointerMove(env, at(to.x, to.y));
    expect(tableCellSelection()).toEqual({ ...chosen, focus: { rowId: "r2", columnId: "c3" } });
    // The range follows a finger that leaves the table no further.
    pointerMove(env, at(5000, 5000));
    expect(tableCellSelection()?.focus).toEqual({ rowId: "r2", columnId: "c3" });
    try {
      pointerCancel(env, at(to.x, to.y));
    } catch {
      /* the rest of the cancel clears previews this environment does not have */
    }
    expect(tableCellSelection()).toEqual(chosen);
  });
});

describe("the bar of a selection without its own (ADR-364 §2)", () => {
  const frame = { camera: { x: 0, y: 0, zoom: 1 }, viewport: { width: 360, height: 640 } };
  const target = (widgets: Widget[], ids = widgets.map((widget) => widget.id)) =>
    moreBarTarget({ selectedIds: ids, frame, settings: DEFAULT_SETTINGS, resolve: (id) => widgets.find((w) => w.id === id) });

  it("stands inside the screen for an object at any edge", () => {
    for (const x of [-2000, -180, 0, 180, 2000]) {
      const placement = target([box("k", x, { type: "kanban", width: 800, height: 600 })])!.placement;
      expect(placement.left).toBeGreaterThanOrEqual(72);
      expect(placement.left + 156).toBeLessThanOrEqual(360);
      expect(placement.top).toBeGreaterThanOrEqual(8);
      expect(placement.top + 51).toBeLessThanOrEqual(640);
    }
  });

  it("offers the other side only of one two-sided sticker, and needs an object", () => {
    expect(target([box("a", 0)])?.peek).toBe(false);
    expect(target([box("a", 0, { backContent: "Answer" })])?.peek).toBe(true);
    expect(target([], ["gone"])).toBeNull();
  });
});
