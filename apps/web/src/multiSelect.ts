import { useSyncExternalStore } from "react";
import { contextTargetAt } from "./canvasTargets";
import type { GestureEnv } from "./gestureEnv";

/**
 * Choosing several objects without Shift (ADR-364 §4).
 *
 * While it is on, a tap adds the object under it to the selection or takes it out. It is one
 * person's transient state: never in the document, over with the selection.
 */
let on = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (on === next) return;
  on = next;
  for (const listener of listeners) listener();
}

export const startMultiSelect = () => set(true);
export const stopMultiSelect = () => set(false);
export const multiSelecting = () => on;

export function useMultiSelecting(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    multiSelecting,
    () => false,
  );
}

/** What a tap at this point chooses: an object with its group, a card, a line or a whole kanban. */
export function objectIdsAt(env: GestureEnv, event: { clientX: number; clientY: number }): string[] {
  const target = contextTargetAt({
    world: env.toWorld(event as Parameters<GestureEnv["toWorld"]>[0]),
    widgets: env.widgets,
    layouts: env.layouts,
    selectedIds: [],
    isCardOfKanban: env.isCardOfKanban,
    resolve: env.widgetById,
    connector: {
      tolerance: 8 / env.camera.zoom,
      stubMax: env.settings.connectors.stubMax,
      stubRatio: env.settings.connectors.stubRatio,
    },
  });
  return target.kind === "selection" ? target.ids : [target.kanbanId];
}

/** The selection after a tap on `ids`; a tap past every object leaves nothing chosen. */
export function toggled(selectedIds: readonly string[], ids: readonly string[]): string[] {
  if (!ids.length) return [];
  return ids.every((id) => selectedIds.includes(id))
    ? selectedIds.filter((id) => !ids.includes(id))
    : [...selectedIds, ...ids.filter((id) => !selectedIds.includes(id))];
}
