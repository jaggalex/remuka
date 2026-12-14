import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, call } from "../apiCall";
import type { TranslationKey } from "../i18n";
import type { GuestSnapshot } from "./GuestCanvas";

export interface FeedbackThread {
  threadId: string;
  stepId: string;
  offsetMs: number | null;
  stepTitle: string;
  stepNumber: number;
  publicationId: string;
  tourTitle: string;
  name: string;
  verified: boolean;
  status: "open" | "answered" | "hidden";
  reported: boolean;
  closed: boolean;
  deleteAt: string | null;
  guestExpiresAt: string | null;
  messages: { author: "guest" | "team"; text: string; createdAt: string }[];
}
interface Page {
  threads: FeedbackThread[];
  more: boolean;
  mailEnabled: boolean;
}
export interface Original {
  snapshot: GuestSnapshot;
  changed: boolean;
}

export function errorKey(error: unknown): TranslationKey {
  if (!(error instanceof ApiError)) return "tf.failed";
  switch (error.code) {
    case "FEEDBACK_LINK":
      return "tf.link";
    case "FEEDBACK_MARKUP":
      return "tf.markup";
    case "FEEDBACK_SESSION":
      return "tf.expired";
    case "MAIL_DISABLED":
      return "tf.unconfigured";
    case "INVALID_CODE":
      return "tf.invalidCode";
    case "BAD_INPUT":
      return "tf.invalid";
    default:
      if (error.status === 429) return "tf.rate";
      if (error.status === 404 || error.status === 403) return "tf.unavailable";
      return "tf.failed";
  }
}

export function useFeedback(
  path: string,
  secret: string | undefined,
  selected: string,
  offset: number,
  asking: boolean,
) {
  const request = useCallback(
    <T>(body: object) =>
      call<T>(path + "/feedback", {
        method: "POST",
        body: secret ? { ...body, key: secret } : body,
      }),
    [path, secret],
  );
  const [pages, setPages] = useState<{ id: string; data: Page }>();
  const [error, setError] = useState<TranslationKey>();
  const [failure, setFailure] = useState<TranslationKey>();
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const running = useRef(false);
  const retry = useRef<{ payload: string; requestId: string }>();
  const id = selected || String(offset);

  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const result = await request<Page>({
        action: "list",
        ...(selected ? { threadId: selected } : { offset }),
      });
      if (sequence.current !== seq) return;
      setPages({ id, data: result });
      setFailure(undefined);
    } catch (cause) {
      if (sequence.current !== seq) return;
      setFailure(errorKey(cause));
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) setPages(undefined);
    }
  }, [id, offset, request, selected]);

  useEffect(() => {
    setError(undefined);
    setFailure(undefined);
    if (asking) return;
    void refresh();
    const tick = () => {
      if (!document.hidden && !running.current) void refresh();
    };
    const timer = window.setInterval(tick, 8000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      ++sequence.current;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [asking, refresh]);

  // Lost responses can be retried with the same key. Never persist message text or mail details.
  async function run<T = { ok: true }>(
    body: { action: string } & Record<string, unknown>,
    done?: (result: T) => void,
  ) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const input = { ...body };
      if (body.action !== "frame") {
        const payload = JSON.stringify(body);
        if (retry.current?.payload !== payload) retry.current = { payload, requestId: crypto.randomUUID() };
        input.requestId = retry.current.requestId;
      }
      const result = await request<T>(input);
      retry.current = undefined;
      done?.(result);
      if (!["frame", "ask", "purge", "delete", "contact"].includes(body.action)) await refresh();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) retry.current = undefined;
      setError(errorKey(cause));
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) setPages(undefined);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    page: pages?.id === id ? pages.data : undefined,
    busy,
    run,
    error,
    failure,
    refresh,
    clear: () => setError(undefined),
  };
}
