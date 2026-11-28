import { describe, expect, it } from "vitest";
import { emptyKanbanState, type Widget } from "@remo/model";
import { kanbanAddCardRows, kanbanWidgetForLayout, layoutKanban } from "./layout";

const kanban: Widget = {
  id: "k",
  type: "kanban",
  parentId: null,
  x: 0,
  y: 0,
  width: 600,
  height: 400,
};

describe("kanban layout", () => {
  it("carries a column's WIP limit into the band", () => {
    const state = emptyKanbanState({
      columns: [{ id: "c", title: "Doing", accent: "#000", width: 300, wipLimit: 2 }],
      swimlanes: [{ id: "l", title: "Team" }],
    });
    const layout = layoutKanban(kanban, [], state);
    expect(layout.columns[0]!.wipLimit).toBe(2);
  });

  it("adds room for a button below a full cell without changing the stored box", () => {
    const old = { ...kanban, height: 160 };
    const card = { ...kanban, type: "card" as const, id: "card", height: 120 };
    const state = emptyKanbanState({
      columns: [{ id: "c", title: "Doing", accent: "#000", width: 300 }],
      swimlanes: [{ id: "l", title: "Team" }],
      cards: { card: { columnId: "c", swimlaneId: "l", order: "a0" } },
    });
    const layout = layoutKanban(old, [card], state);
    const [row] = kanbanAddCardRows(layout);
    const [face] = layout.placements;
    expect(row!.empty).toBe(false);
    expect(row!.rect.y).toBeGreaterThan(face!.y + face!.height / 2);
    expect(row!.rect.y + row!.rect.height).toBeLessThan(layout.top + layout.height);
    const painted = kanbanWidgetForLayout(old, layout);
    expect(painted.height).toBeGreaterThan(old.height);
    expect(painted.y - painted.height / 2).toBe(layout.top);
    expect(old.height).toBe(160);
  });
});
