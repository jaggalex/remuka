import { describe, expect, it, vi } from "vitest";
import type { GestureEnv } from "./gestureEnv";
import { pointerDown } from "./gesturePointerDown";
import { pointerMove } from "./gesturePointerMove";
import { createTouchPress } from "./touchPress";

const press = (x: number, y: number, pointerType = "touch") =>
  ({ clientX: x, clientY: y, pointerType, pointerId: 1, button: 0 }) as React.PointerEvent<HTMLElement>;

function setup() {
  const machine = { down: vi.fn(), move: vi.fn(), up: vi.fn(), cancel: vi.fn() };
  const env = { selectedIds: ["before"], onSelect: vi.fn(), togglePressRef: { current: null } };
  return { machine, env, touch: createTouchPress(machine)(env as unknown as GestureEnv) };
}

describe("a finger is not a press yet (ADR-360)", () => {
  it("presses on the release of a tap", () => {
    const { machine, env, touch } = setup();
    const landed = press(10, 10);
    touch.onPointerDown(landed);
    touch.onPointerMove(press(14, 12));
    expect(machine.down).not.toHaveBeenCalled();
    touch.onPointerUp();
    expect(machine.down).toHaveBeenCalledExactlyOnceWith(env, landed, "tap");
    expect(machine.move).not.toHaveBeenCalled();
    expect(machine.up).toHaveBeenCalledOnce();
  });

  it("presses where it landed once it travels", () => {
    const { machine, env, touch } = setup();
    const landed = press(10, 10);
    touch.onPointerDown(landed);
    touch.onPointerMove(press(30, 10));
    expect(machine.down).toHaveBeenCalledExactlyOnceWith(env, landed, "drag");
    expect(machine.move).toHaveBeenCalledOnce();
    touch.onPointerUp();
    expect(machine.down).toHaveBeenCalledOnce();
  });

  it("leaves no press behind when it is cancelled or opened a menu", () => {
    for (const drop of ["cancel", "menu"] as const) {
      const { machine, env, touch } = setup();
      touch.onPointerDown(press(10, 10));
      if (drop === "cancel") touch.onPointerCancel(press(10, 10));
      else touch.dropTouch();
      touch.onPointerMove(press(90, 90));
      touch.onPointerUp();
      expect(machine.down, drop).not.toHaveBeenCalled();
      expect(env.onSelect, drop).not.toHaveBeenCalled();
    }
  });

  it("gives back the selection of a drag that became a pinch", () => {
    const { machine, env, touch } = setup();
    touch.onPointerDown(press(10, 10));
    touch.onPointerMove(press(60, 10));
    touch.onPointerCancel(press(60, 10));
    expect(env.onSelect).toHaveBeenCalledExactlyOnceWith(["before"]);
    expect(machine.cancel).toHaveBeenCalledOnce();
  });

  it("does not delay a mouse or a pen", () => {
    for (const type of ["mouse", "pen"]) {
      const { machine, touch } = setup();
      touch.onPointerDown(press(10, 10, type));
      expect(machine.down).toHaveBeenCalledOnce();
    }
  });
});

/** The smallest environment in which a press on an empty board can be read. */
function emptyBoard(readOnly = false) {
  const camera = { x: 0, y: 0, zoom: 2 };
  const calls = { onSelect: vi.fn(), onCamera: vi.fn(), setMarquee: vi.fn() };
  const env = {
    camera, cameraNow: () => camera, readOnly, widgets: [], layouts: new Map(), selectedIds: [], creationTool: null,
    settings: { connectors: { stubMax: 1, stubRatio: 1 }, text: { fontFamily: "sans" } },
    dragRef: { current: null }, marqueeRef: { current: null }, connectPendingRef: { current: null }, togglePressRef: { current: null },
    connectorLabelAt: () => null, isCardOfKanban: () => false, widgetById: () => undefined,
    toWorld: () => ({ x: 0, y: 0 }), setRotationHover: vi.fn(), setTableHover: vi.fn(), setTableRefused: vi.fn(),
    setCursor: vi.fn(), publishCursor: vi.fn(), ...calls,
  };
  return { calls, env: env as unknown as GestureEnv, camera };
}

describe("what the machine does with a finger", () => {
  it("pans bare canvas with a moving finger and leaves the selection alone", () => {
    const { calls, env } = emptyBoard();
    pointerDown(env, press(100, 100), "drag");
    pointerMove(env, press(110, 80));
    expect(calls.onCamera).toHaveBeenCalledExactlyOnceWith({ x: -5, y: 10, zoom: 2 });
    expect(calls.onSelect).not.toHaveBeenCalled();
    expect(calls.setMarquee).not.toHaveBeenCalled();
  });

  it("keeps the marquee for the mouse, the pen and Shift", () => {
    for (const event of [press(0, 0, "mouse"), press(0, 0, "pen")]) {
      const { calls, env } = emptyBoard();
      pointerDown(env, event);
      expect(calls.setMarquee).toHaveBeenCalledOnce();
    }
    const { calls, env } = emptyBoard();
    pointerDown(env, { ...press(0, 0), shiftKey: true } as React.PointerEvent<HTMLElement>, "drag");
    expect(calls.setMarquee).toHaveBeenCalledOnce();
  });

  it("adds a pan to a camera the wheel changed meanwhile (UX-111)", () => {
    const { calls, env, camera } = emptyBoard();
    pointerDown(env, { ...press(100, 100, "mouse"), button: 1 } as React.PointerEvent<HTMLElement>);
    Object.assign(camera, { x: 300, y: 50, zoom: 4 });
    pointerMove(env, press(104, 100, "mouse"));
    expect(calls.onCamera).toHaveBeenLastCalledWith({ x: 299, y: 50, zoom: 4 });
  });
});
