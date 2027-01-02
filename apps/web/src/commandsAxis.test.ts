import { describe, expect, it } from "vitest";
import { AXIS_COMMANDS, axisCommandsFor, type AxisTarget } from "./commandsAxis";

/**
 * A table axis and a kanban axis read the same (ADR-324 §1, T322 A3): one list, one
 * order — rename, insert before and after, move back and forward, the axis's own, delete.
 */
const SHARED = ["axis.rename", "axis.insertBefore", "axis.insertAfter", "axis.moveBack", "axis.moveForward"];
const ids = (target: AxisTarget) => axisCommandsFor(target).map((command) => command.id);

describe("the axis commands", () => {
  it("open every axis menu with the same five actions and end it with delete", () => {
    for (const target of ["table.column", "table.row", "kanban.column", "kanban.lane"] as const) {
      expect(ids(target).slice(0, 5), target).toEqual(SHARED);
      expect(ids(target).at(-1), target).toBe("axis.delete");
    }
  });

  it("puts each container's own commands between the shared ones and delete", () => {
    expect(ids("table.column")).toEqual([...SHARED, "axis.size", "axis.duplicate", "axis.vertical", "axis.delete"]);
    expect(ids("table.row")).toEqual([...SHARED, "axis.size", "axis.duplicate", "axis.vertical", "axis.delete"]);
    expect(ids("kanban.column")).toEqual([...SHARED, "kanban.column.color", "kanban.column.wip", "axis.delete"]);
    expect(ids("kanban.lane")).toEqual([...SHARED, "axis.delete"]);
  });

  it("gives every row its words for the axis, and pairs the two moves", () => {
    for (const target of ["table.column", "table.row", "kanban.column", "kanban.lane"] as const) {
      const commands = axisCommandsFor(target);
      for (const command of commands) expect(command.text, `${target} ${command.id}`).toBeTruthy();
      const back = commands.find((command) => command.id === "axis.moveBack")!;
      const forward = commands.find((command) => command.id === "axis.moveForward")!;
      expect(back.pairedWithNext).toBe(true);
      expect(commands.indexOf(forward)).toBe(commands.indexOf(back) + 1);
      expect(forward.visible, target).toBeTruthy();
    }
    expect(new Set(AXIS_COMMANDS.map((command) => command.id)).size).toBe(AXIS_COMMANDS.length);
  });
});
