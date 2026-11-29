import { useCallback, useEffect } from "react";
import type { BoardDocument } from "@remo/doc";
import { type SelectionCommandSurface, type SelectionMetricName } from "@remo/metrics";
import type { Widget } from "@remo/model";
import { currentOrgSlug } from "../accessSnapshot";
import { call } from "../apiCall";

interface Target {
  objectType: string;
  scope: string;
  selectionCount: number;
}

interface CommandFact extends Target {
  commandId: string;
  surface: SelectionCommandSurface;
}

const activeTargets = new WeakMap<BoardDocument, { ids: readonly string[]; since: number }>();
const activePart = new WeakMap<BoardDocument, { scope: string; since: number }>();
const undoFact = Symbol("selection command");
const knownTypes = new Set(["sticky_note", "shape", "text", "connector", "image", "frame", "kanban", "card"]);

function record(name: SelectionMetricName, props: Target, slug = currentOrgSlug()): void {
  if (typeof window === "undefined" || !slug) return;
  void call<{ ok: boolean }>(`/selection/used?org=${encodeURIComponent(slug)}`, {
    method: "POST",
    body: { name, props },
  }).catch(() => undefined);
}

function matchingIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a);
  return b.every(id => ids.has(id));
}

function widgetType(widget: Widget): string {
  if (widget.type === "frame" && widget.layout?.kind === "table" && widget.layout.active !== false) return "table";
  return knownTypes.has(widget.type) ? widget.type : "other";
}

export function selectionTarget(widgets: readonly Widget[], ids: readonly string[]): Target {
  const selected = new Set(ids);
  const types = new Set(widgets.filter(widget => selected.has(widget.id)).map(widgetType));
  return {
    objectType: types.size > 1 ? "mixed" : types.values().next().value ?? (ids.length ? "other" : "canvas"),
    scope: ids.length > 1 ? "selection" : ids.length ? "object" : "canvas",
    selectionCount: ids.length,
  };
}

/** Record one target for the denominator, even across board updates while it stays selected. */
export function useSelectionMetrics(board: BoardDocument, widgets: readonly Widget[], ids: readonly string[]) {
  useEffect(() => {
    if (!ids.length) {
      activeTargets.delete(board);
      return;
    }
    if (matchingIds(activeTargets.get(board)?.ids ?? [], ids)) return;
    activeTargets.set(board, { ids, since: performance.now() });
    record("command.selection", selectionTarget(widgets, ids));
  }, [board, widgets, ids]);

  useEffect(() => {
    const onUndo = (event: { type: string; stackItem: { meta: Map<unknown, unknown> } }) => {
      if (event.type !== "undo") return;
      const previous = event.stackItem.meta.get(undoFact) as
        | { command: CommandFact; ranAt: number; org: string } | undefined;
      if (!previous) return;
      const undoMs = Math.max(0, Math.round(performance.now() - previous.ranAt));
      const payload = { ...previous.command, undoMs };
      if (undoMs <= 5000) record("command.undo", payload, previous.org);
    };
    board.undo.on("stack-item-popped", onUndo);
    return () => board.undo.off("stack-item-popped", onUndo);
  }, [board]);
}

/** All command surfaces pass their action here. A synchronous mutation tags its own undo step. */
export function executeSelectionCommand<Result>(
  board: BoardDocument,
  target: Target,
  commandId: string,
  surface: SelectionCommandSurface,
  action: () => Result,
  ids: readonly string[] = [],
): Result {
  const org = currentOrgSlug();
  if (!org) return action();

  const active = activeTargets.get(board);
  const ranAt = performance.now();
  const previous = board.undo.undoStack.at(-1);
  const command: CommandFact = { ...target, commandId, surface };
  const result = action();
  const step = board.undo.undoStack.at(-1);
  if (step && step !== previous) step.meta.set(undoFact, { command, ranAt, org });
  const part = activePart.get(board);
  const since = ids.length && active && matchingIds(active.ids, ids)
    ? active.since
    : surface === "menu" && part?.scope === target.scope ? part.since : undefined;
  const elapsed = since === undefined ? undefined : Math.max(0, Math.round(ranAt - since));
  const payload = elapsed === undefined ? command : { ...command, selectionMs: Math.min(elapsed, 86400000) };
  record("command.run", payload, org);
  return result;
}

export function executePartCommand<Result>(
  board: BoardDocument,
  scope: string,
  commandId: string,
  action: () => Result,
  surface: SelectionCommandSurface = "menu",
  selectionCount = 1,
): Result {
  return executeSelectionCommand(board, partTarget(scope, selectionCount), commandId, surface, action);
}

function partTarget(scope: string, selectionCount: number): Target {
  const objectType = scope.startsWith("table.") ? "table" : scope === "kanban.card" ? "card" : "kanban";
  return { scope, objectType, selectionCount };
}

export function recordPartTarget(board: BoardDocument, scope: string, selectionCount = 1): void {
  activePart.set(board, { scope, since: performance.now() });
  record("command.selection", partTarget(scope, selectionCount));
}

export function useSelectedCommand(board: BoardDocument, ids: readonly string[]) {
  return useCallback(<Result>(
    commandId: string, action: () => Result, surface: SelectionCommandSurface = "bar",
  ): Result => {
    if (!currentOrgSlug()) return action();
    const selected = ids.flatMap(id => {
      const widget = board.readWidget(id);
      return widget ? [widget] : [];
    });
    return executeSelectionCommand(board, selectionTarget(selected, ids), commandId, surface, action, ids);
  }, [board, ids]);
}
