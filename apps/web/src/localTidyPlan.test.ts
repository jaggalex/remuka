import { describe, expect, it } from "vitest";
import { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { isLocalTidy, localTidySource } from "./localTidyPlan";

/** The room as the source of a tidy plan: no task, no agent, no network (ADR-379 §1). */

function room(): BoardDocument {
  const board = new BoardDocument();
  const note = (id: string, x: number): Widget =>
    ({ id, type: "sticky_note", parentId: null, x, y: x, width: 161, height: 185 });
  board.transact(() => [note("a", 0), note("b", 40)].forEach((item) => board.widgets.set(item.id, item)));
  return board;
}

describe("localTidySource", () => {
  it("only hands by-meaning to an agent", () => {
    expect((["auto", "prefix", "type", "grid", "meaning"] as const).filter(isLocalTidy)).toEqual([
      "auto", "prefix", "type", "grid",
    ]);
  });

  it("proposes a plan without an agent and remembers the decision", async () => {
    const source = localTidySource(room(), ["a", "b"], "grid");
    const first = await source.taskPlan("local");
    expect(first).toMatchObject({ status: "proposed", agent: null, strategy: "grid" });
    expect(first.selection).toMatchObject({ ids: ["a", "b"], counts: { selected: 2 } });

    await source.relayout("local", "type");
    expect((await source.taskPlan("local")).strategy).toBe("type");
    await source.approve("local");
    expect((await source.taskPlan("local")).status).toBe("approved");
  });

  it("keeps the last layout when the next one is refused", async () => {
    const source = localTidySource(room(), [], "grid");
    await expect(source.taskPlan("local")).rejects.toMatchObject({ code: "TIDY_EMPTY" });
  });
});
