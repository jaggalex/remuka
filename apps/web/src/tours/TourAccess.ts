import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, call } from "../apiCall";
import type { Tour } from "../tourTypes";

export const TourAccess = createContext<ReturnType<typeof useRoomTours> | null>(null);

export function useRoomTours(boardId: string, enabled: boolean, canEdit: boolean, ready: boolean,
  publisher: { manage: boolean; publish: boolean; limited: boolean }) {
  const path = "/boards/" + encodeURIComponent(boardId) + "/tours";
  const [tours, setTours] = useState<Tour[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const generation = useRef(0);
  const reload = useCallback(async () => {
    if (!enabled) return;
    const ticket = ++generation.current;
    try {
      const result = await call<{ tours: Tour[] }>(path);
      if (ticket !== generation.current) return;
      setTours(result.tours);
      setStatus("ready");
    } catch (error) {
      if (ticket !== generation.current) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) setTours([]);
      setStatus("failed");
      throw error;
    }
  }, [enabled, path]);

  useEffect(() => {
    setTours([]);
    setStatus("loading");
    if (!enabled) return;
    const refresh = () => {
      void reload().catch(() => {});
    };
    refresh();
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      generation.current++;
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, reload]);

  // Reuse a request ID only for an exact retry after a lost response.
  const last = useRef<{ key: string; requestId: string }>();
  async function mutate<T>(input: object) {
    if (!enabled || !canEdit) throw new Error("403");
    const key = JSON.stringify([path, input]);
    if (last.current?.key !== key) last.current = { key, requestId: crypto.randomUUID() };
    try {
      const data = await call<T>(path, { method: "POST", body: { ...input, requestId: last.current.requestId } });
      last.current = undefined;
      generation.current++;
      setStatus("ready");
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw new Error(String(error.status));
      throw error;
    }
  }
  async function save(tour: Tour) {
    const { tour: saved } = await mutate<{ tour: Tour }>({ action: "save", tour });
    setTours((items) => [saved, ...items.filter((item) => item.tourId !== saved.tourId)]);
    return saved;
  }
  async function remove({ tourId, revision }: Tour) {
    await mutate({ action: "delete", tourId, revision });
    setTours((items) => items.filter((item) => item.tourId !== tourId));
  }
  return { enabled, canEdit, ready, publisher, boardId, tours, status, reload, save, remove };
}
