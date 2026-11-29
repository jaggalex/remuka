import { useCallback, useRef, useState } from "react";
import { api } from "./api";
import { currentRoom } from "./identity";
import { newIdempotencyKey } from "./idempotency";

/** The two confirmed sides of a section (ADR-320). */
export type AnswersTarget = "answers" | "questions";

export interface AnswersRequest {
  frameId: string;
  target: AnswersTarget;
}

/**
 * The facilitator's show/hide command, with the one state the document cannot carry:
 * a request that has not been confirmed yet, and a refusal that can be retried.
 *
 * The confirmed side stays in the document (`answers:<frameId>`); the snapshot is the
 * only source of truth for what the room sees. This hook never writes the document
 * itself: the server command does, and the sync update flips the side.
 */
export function useSectionAnswers({ connected }: { connected: boolean }) {
  const [pending, setPending] = useState<AnswersRequest | null>(null);
  const [error, setError] = useState<AnswersRequest | null>(null);
  // The bar keeps focus while the server answers, so the button is not disabled during
  // the request; this guard is what stops a second press instead.
  const inFlight = useRef(false);

  const run = useCallback(
    async (frameId: string, target: AnswersTarget) => {
      if (!connected || inFlight.current) return;
      inFlight.current = true;
      const request = { frameId, target };
      setError(null);
      setPending(request);
      try {
        await api.runCommand(
          currentRoom(),
          { command: "board.frame.answers", input: { frameId, target } },
          newIdempotencyKey(),
        );
      } catch {
        setError(request);
      } finally {
        inFlight.current = false;
        setPending(null);
      }
    },
    [connected],
  );

  return { pending, error, run };
}
