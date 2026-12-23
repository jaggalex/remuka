import { useEffect, useRef } from "react";
import { aimsAt } from "./selection-ui/placement";

/** A pointer that rests on another row this long has chosen it, wherever it was going. */
const REST_MS = 300;

/**
 * The hover rule of a menu with submenus (ADR-358).
 *
 * A submenu opens when the pointer enters its row, so a straight line to the submenu's
 * lower rows used to run over the rows below and swap the submenu on the way. While the
 * pointer heads for the open submenu, a row it crosses waits: it acts when the pointer
 * turns away or comes to rest. One tracker serves the whole chain of levels.
 */
export function useSubmenuAim() {
  const from = useRef<{ x: number; y: number; level: number } | null>(null);
  const panels = useRef(new Map<number, HTMLElement>());
  const waiting = useRef<{ run: () => void; timer: number } | null>(null);
  const api = useRef({
    /** The panel of one level; the menu itself is level 1. */
    panel(level: number, element: HTMLElement | null) {
      if (element) panels.current.set(level, element);
      else panels.current.delete(level);
    },
    cancel() {
      window.clearTimeout(waiting.current?.timer);
      waiting.current = null;
    },
    aims(event: { clientX: number; clientY: number }) {
      const target = from.current && panels.current.get(from.current.level + 1);
      return Boolean(from.current && target &&
        aimsAt(from.current, { x: event.clientX, y: event.clientY }, target.getBoundingClientRect()));
    },
    wait(run: () => void) {
      api.cancel();
      waiting.current = { run, timer: window.setTimeout(() => { waiting.current = null; run(); }, REST_MS) };
    },
    /** The pointer entered a row; `act` opens its submenu or closes another row's. */
    enter(event: React.PointerEvent<HTMLElement>, act: () => void) {
      api.cancel();
      if (event.currentTarget.getAttribute("aria-expanded") === "true") return;
      if (api.aims(event)) api.wait(act);
      else act();
    },
    move(event: React.PointerEvent<HTMLElement>, level: number) {
      const row = (event.target as HTMLElement).closest?.('[aria-expanded="true"]');
      if (row) from.current = { x: event.clientX, y: event.clientY, level };
      const next = waiting.current?.run;
      if (!next) return;
      if (api.aims(event)) api.wait(next);
      else {
        api.cancel();
        next();
      }
    },
  }).current;

  useEffect(() => api.cancel, [api]);
  return api;
}

export type SubmenuAim = ReturnType<typeof useSubmenuAim>;
