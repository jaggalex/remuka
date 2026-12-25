import type { MouseEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "./settings";
import type { Widget } from "@remo/model";
import type { GestureEnv } from "./gestureEnv";
import { doubleClick } from "./gestureDoubleClick";

/** A double click on an object never falls through to the empty canvas (ADR-367). */

const at = (type: Widget["type"], extra: Partial<Widget> = {}): Widget =>
  ({ id: "o", type, parentId: null, x: 0, y: 0, width: 200, height: 200, style: {}, ...extra }) as Widget;

function click(widget: Widget | null, point = { x: 100, y: 100 }) {
  const widgets = widget ? [widget] : [];
  const calls = { onSelect: vi.fn(), onEdit: vi.fn(), onLockedEdit: vi.fn(), onCreateSticker: vi.fn() };
  const env = {
    ...calls,
    camera: { x: 0, y: 0, zoom: 1 },
    settings: DEFAULT_SETTINGS,
    widgets,
    layouts: new Map(),
    selectedIds: [],
    isCardOfKanban: () => false,
    toWorld: () => point,
    worldToScreenPoint: (value: unknown) => value,
    widgetById: (id: string) => widgets.find((entry) => entry.id === id),
    readOnly: false,
    creationTool: null,
  } as unknown as GestureEnv;
  doubleClick(env, { clientX: point.x, clientY: point.y } as MouseEvent<HTMLElement>);
  return calls;
}

describe("double click", () => {
  it("selects a locked object and says why it does not open", () => {
    for (const extra of [{}, { groupId: "g" }]) {
      const calls = click(at("sticky_note", { locked: true, ...extra }));
      expect(calls.onCreateSticker).not.toHaveBeenCalled();
      expect(calls.onEdit).not.toHaveBeenCalled();
      expect(calls.onSelect).toHaveBeenCalledWith(["o"]);
      expect(calls.onLockedEdit).toHaveBeenCalledWith("o");
    }
  });

  it("only selects an object that has no text", () => {
    for (const type of ["timer", "stamp"] as const) {
      const calls = click(at(type));
      expect(calls.onCreateSticker, type).not.toHaveBeenCalled();
      expect(calls.onSelect, type).toHaveBeenCalledWith(["o"]);
      expect(calls.onLockedEdit, type).not.toHaveBeenCalled();
    }
  });

  it("still edits a sticker, and adds one on empty canvas and inside a section", () => {
    expect(click(at("sticky_note")).onEdit).toHaveBeenCalledWith("o", undefined);
    expect(click(null).onCreateSticker).toHaveBeenCalled();
    expect(click(at("frame")).onCreateSticker).toHaveBeenCalled();
  });
});
