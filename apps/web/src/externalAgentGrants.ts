import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, call } from "./apiCall";
import type { ExternalAgentMode } from "./ExternalAgentPermissionFields";

/** One access issued to an external agent, as the server lists it. */
export interface RoomGrant {
  id: string;
  mode: ExternalAgentMode | "tour_draft" | "tour_source";
  expiresAt: string;
  revokedAt: string | null;
}

export const roomGrantsPath = (boardId: string) =>
  `/boards/${encodeURIComponent(boardId)}/external-agent-grants`;

export function revokeRoomGrant(boardId: string, id: string): Promise<unknown> {
  return call(`${roomGrantsPath(boardId)}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function grantsInForce(grants: readonly RoomGrant[], now = Date.now()): RoomGrant[] {
  return grants.filter((grant) => !grant.revokedAt && Date.parse(grant.expiresAt) > now);
}

export type GrantsState = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; grants: RoomGrant[] };

/**
 * What an external agent really holds in this room (ADR-375). The answer is always the
 * server's: a revocation is followed by a new read, so a half-finished one is visible.
 */
export function useRoomGrants(boardId: string, enabled: boolean) {
  const [state, setState] = useState<GrantsState>({ kind: "loading" });
  const [revoking, setRevoking] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const busy = useRef(false);
  const live = useRef(0);

  const load = useCallback(async () => {
    const request = ++live.current;
    try {
      const { grants } = await call<{ grants: RoomGrant[] }>(roomGrantsPath(boardId));
      if (request === live.current) setState({ kind: "ready", grants: grantsInForce(grants) });
    } catch {
      if (request === live.current) setState({ kind: "failed" });
    }
  }, [boardId]);

  useEffect(() => {
    if (!enabled) return;
    setState({ kind: "loading" });
    void load();
    return () => { live.current += 1; };
  }, [enabled, load]);

  const revokeAll = async () => {
    if (busy.current || state.kind !== "ready") return;
    busy.current = true;
    setRevoking(true);
    setRevokeFailed(false);
    let failed = false;
    for (const grant of state.grants) {
      try {
        await revokeRoomGrant(boardId, grant.id);
      } catch (failure) {
        // 404: another manager revoked it first, which is the wanted result.
        if (!(failure instanceof ApiError && failure.status === 404)) failed = true;
      }
    }
    await load();
    busy.current = false;
    setRevokeFailed(failed);
    setRevoking(false);
  };

  return { state, revoking, revokeFailed, revokeAll, reload: () => { setState({ kind: "loading" }); void load(); } };
}
