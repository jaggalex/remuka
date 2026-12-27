import { useCallback, useEffect, useState } from "react";

export type RoomConnectionNotice = {
  kind: "session" | "access" | "full" | "moved";
  text: string;
  action?: { label: string; run: () => void };
};

export type BoardNotice = string | RoomConnectionNotice;

/**
 * A transient line under the canvas ("the connector limit is 32").
 *
 * The timer belongs to the message, not to App: every caller only shows a sentence, and
 * the message clears itself. Keeping it here is why App can stay a controller (ADR-093).
 */
export function useNotice(milliseconds = 4000) {
  const [notice, setNotice] = useState<BoardNotice | null>(null);

  useEffect(() => {
    if (!notice) return;
    // Two reasons in one notice take longer to read than a short line.
    const long = typeof notice === "string" ? Math.min(notice.length * 60, 12_000) : 0;
    const timer = window.setTimeout(() => setNotice(null), Math.max(milliseconds, long));
    return () => window.clearTimeout(timer);
  }, [notice, milliseconds]);

  /** Null takes a sentence down when the next action makes it old; a connection notice stays. */
  const showNotice = useCallback((next: BoardNotice | null) => {
    setNotice((current) => (next === null && typeof current === "object" ? current : next));
  }, []);

  return { notice, showNotice };
}
