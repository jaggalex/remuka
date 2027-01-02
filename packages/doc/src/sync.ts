import { Awareness } from "y-protocols/awareness";
import { WebsocketProvider } from "y-websocket";
import type { BoardDocument } from "./board";
import {
  computeSaveState,
  decodeSaveAck,
  encodeSaveAck,
  OFFLINE_EDIT_LIMIT,
  SAVE_ACK_MESSAGE,
  type SaveState,
} from "./save-status";
import { COMMENTS_CHANGED_MESSAGE } from "./comment-signal";
import type { PresenceUser } from "./presence";
import { VOTES_CHANGED_MESSAGE } from "./vote-signal";

export type { SaveState } from "./save-status";
export type ConnectionStatus = "connecting" | "connected" | "disconnected";

export interface ConnectOptions {
  /** ws:// endpoint of the sync service. */
  url: string;
  /** Room name — one board per room. */
  room: string;
  user: PresenceUser;
  /** Cross-tab sync without a server round trip; harmless but noisy in tests. */
  disableBroadcast?: boolean;
  /** Keep durability accounting when reconnecting the same authorised room document. */
  checkpoint?: { local: number; acknowledged: number };
  /** Wait for a fresh access decision before another WebSocket handshake. */
  pauseOnAccessChange?: boolean;
  /**
   * Extra query parameters for the socket URL.
   *
   * The public-link token travels here: y-websocket appends them, and the sync service
   * decides the role from them during the upgrade (spec/IAM-v1.md §7).
   */
  params?: Record<string, string>;
  /**
   * The server closed the socket because access changed (4403) or the session ended
   * (4401). The app refreshes its access view instead of silently reconnecting into
   * the same denial.
   */
  onAccessChanged?: (code: number) => void;
  /**
   * The server closed the socket because this address is being retired (4001, ADR-254
   * §6). The reason carries `moved:<origin>`; the app shows a short banner and reloads
   * the same path and query on the new origin. The connection does not reconnect: every
   * attempt would be closed the same way.
   */
  onMoved?: (target: string | null) => void;
  /**
   * The server closed the socket for a write budget (ADR-173): 4429 when this session
   * writes too fast, 4413 when the room is full. The connection waits before it tries
   * again instead of resending the same frame into the same refusal.
   */
  onLimited?: (code: typeof CLOSE_RATE_LIMITED | typeof CLOSE_ROOM_FULL) => void;
}

/** Close codes of the write budgets (ADR-173); the server uses the same numbers. */
export const CLOSE_RATE_LIMITED = 4429;
export const CLOSE_ROOM_FULL = 4413;

/**
 * The close code of a retired address (ADR-254 §6), and the reason it carries.
 *
 * `moved:https://app.remuka.com` — the value is an origin, never a path: the client
 * keeps the page it is on. Anything else in the field (a missing reason, a hostile or
 * broken value) yields `null`, and the caller shows the banner without moving.
 */
export const CLOSE_MOVED = 4001;

export function movedTarget(reason: string | null | undefined): string | null {
  const value = String(reason ?? "");
  if (!value.startsWith("moved:")) return null;
  try {
    const url = new URL(value.slice("moved:".length).trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * How long to wait before reconnecting after a budget close: doubling from the base,
 * capped. A room-full close waits longer — space only returns when someone deletes.
 */
export function limitBackoffMs(code: number, attempt: number): number {
  const base = code === CLOSE_ROOM_FULL ? 30_000 : 5_000;
  const cap = code === CLOSE_ROOM_FULL ? 300_000 : 60_000;
  return Math.min(cap, base * 2 ** Math.max(0, attempt));
}

export interface BoardConnection {
  provider: WebsocketProvider;
  awareness: Awareness;
  status(): ConnectionStatus;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  onSynced(listener: (synced: boolean) => void): () => void;
  saveState(): SaveState;
  onSaveState(listener: (state: SaveState) => void): () => void;
  /**
   * A nudge that the board's comments changed (ADR-104 amendment). Comments are server
   * rows, so the socket carries one empty frame instead of a document update.
   */
  onCommentsChanged(listener: () => void): () => void;
  /**
   * A nudge that the board's voting session changed (ADR-115). A vote is a server row,
   * so the socket carries one empty frame instead of a document update.
   */
  onVotesChanged(listener: () => void): () => void;
  setCursor(cursor: { x: number; y: number } | null): void;
  /** Announce a new name, colour or account without leaving the room (ADR-149/151). */
  setUser(user: PresenceUser): void;
  disconnect(): void;
}

/**
 * The last presence clock a document has announced (ADR-380).
 *
 * The room knows a tab by the document's client id and ignores presence whose clock is not
 * newer. A changed role opens another connection for the same document; a clock that began
 * again from zero left the person out of everybody's list until it caught up.
 */
const presenceClocks = new WeakMap<BoardDocument["doc"], number>();

/** WebSocket.OPEN, without relying on a DOM global in unit tests. */
const SOCKET_OPEN = 1;

/**
 * Join the board's room (ADR-016).
 *
 * The transport is the only thing this adds: the document already is the source of
 * truth, so a remote update simply arrives as another transaction and no merge
 * code exists anywhere in the app.
 *
 * Save state is separate from connection state (ADR-084): `saved` is set only after
 * the server acknowledges a persisted cumulative sequence, never after a local write.
 */
export function connectBoard(
  doc: BoardDocument,
  options: ConnectOptions,
): BoardConnection {
  const awareness = new Awareness(doc.doc);
  const own = awareness.meta.get(awareness.clientID);
  if (own) own.clock = Math.max(own.clock, presenceClocks.get(doc.doc) ?? 0);
  awareness.setLocalStateField("user", options.user);

  const provider = new WebsocketProvider(options.url, options.room, doc.doc, {
    awareness,
    disableBc: options.disableBroadcast ?? false,
    ...(options.params ? { params: options.params } : {}),
  });

  /**
   * Awareness entries age out after ~30 s of silence. The protocol library already
   * renews the local state every ~15 s, and the sync service renews the clock on
   * behalf of clients whose tab is hidden and therefore throttled — see
   * `apps/sync/server.mjs`. All this side has to do is re-announce itself when it
   * comes back to the foreground, so peers see the cursor without waiting.
   */
  const onVisible = () => {
    if (document.visibilityState === "visible") {
      awareness.setLocalStateField("heartbeat", Date.now());
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisible);
  }

  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const commentsListeners = new Set<() => void>();
  const votesListeners = new Set<() => void>();
  const syncListeners = new Set<(synced: boolean) => void>();
  const saveListeners = new Set<(state: SaveState) => void>();
  let current: ConnectionStatus = "connecting";
  let hasSynced = false;

  /**
   * Cumulative local update numbers. One ack covers every update up to its sequence,
   * so `pending` is just the difference and a reconnect does not need a queue table.
   */
  const checkpoint = options.checkpoint ?? { local: 0, acknowledged: 0 };

  const publish = (status: ConnectionStatus) => {
    if (status === current) return;
    current = status;
    for (const listener of statusListeners) listener(status);
    publishSave();
  };

  const saveState = (): SaveState => {
    const pending = Math.max(0, checkpoint.local - checkpoint.acknowledged);
    return computeSaveState({
      connection: current,
      synced: provider.synced,
      hasSynced,
      pending,
      blocked: pending >= OFFLINE_EDIT_LIMIT,
    });
  };

  const publishSave = () => {
    const state = saveState();
    for (const listener of saveListeners) listener(state);
  };

  const requestAck = () => {
    if (checkpoint.local <= checkpoint.acknowledged) return;
    const socket = provider.ws;
    if (!socket || socket.readyState !== SOCKET_OPEN) return;
    socket.send(encodeSaveAck(checkpoint.local));
  };

  /**
   * The client's sync step 1 asks the server for its state, but the server also sends
   * its own step 1 so the client answers with its offline updates. `synced` arrives
   * before that answer is processed; a few retries make the ack request land after the
   * update without trusting a single timer.
   */
  const ackTimers = new Set<number>();
  const scheduleAck = () => {
    for (const delay of [0, 250, 1000]) {
      const timer = window.setTimeout(() => {
        ackTimers.delete(timer);
        requestAck();
      }, delay);
      ackTimers.add(timer);
    }
  };

  provider.on("status", (event: { status: ConnectionStatus }) => {
    publish(event.status);
    if (event.status === "connected") scheduleAck();
  });
  provider.on("sync", (synced: boolean) => {
    if (synced) hasSynced = true;
    for (const listener of syncListeners) listener(synced);
    publishSave();
    if (synced) scheduleAck();
  });
  /** Budget closes in a row; a connection that stays up resets it. */
  let limitedAttempts = 0;
  let limitTimer: number | null = null;
  let limitResetTimer: number | null = null;

  // The room removes the presence of a connection that drops and takes back only a newer one.
  // The next connection announces what stands here, so it has to be newer already (ADR-380).
  provider.on("status", (event: { status: ConnectionStatus }) => {
    if (event.status === "disconnected") awareness.setLocalState(awareness.getLocalState());
  });

  provider.on("connection-close", (event: { code?: number; reason?: string }) => {
    publish("disconnected");
    if (limitResetTimer !== null) {
      window.clearTimeout(limitResetTimer);
      limitResetTimer = null;
    }
    if (event?.code === 4403 || event?.code === 4401) {
      if (options.pauseOnAccessChange) provider.disconnect();
      options.onAccessChanged?.(event.code);
    }
    if (event?.code === CLOSE_MOVED) {
      // This address is retired; reconnecting would be closed the same way. Stop the
      // provider, then let the app move the page (banner first, then reload).
      provider.disconnect();
      options.onMoved?.(movedTarget(event.reason));
    }
    if (event?.code === CLOSE_RATE_LIMITED || event?.code === CLOSE_ROOM_FULL) {
      const code = event.code;
      // y-websocket reconnects in 100 ms after a connection that was up; that would
      // resend the refused frame at once. Stop it, wait, then let it try again.
      provider.disconnect();
      if (limitTimer !== null) window.clearTimeout(limitTimer);
      limitTimer = window.setTimeout(() => {
        limitTimer = null;
        provider.connect();
      }, limitBackoffMs(code, limitedAttempts));
      limitedAttempts += 1;
      options.onLimited?.(code);
    }
  });
  provider.on("status", (event: { status: ConnectionStatus }) => {
    // A minute connected means the budget recovered; the next refusal starts over.
    if (event.status !== "connected" || limitedAttempts === 0) return;
    if (limitResetTimer !== null) window.clearTimeout(limitResetTimer);
    limitResetTimer = window.setTimeout(() => {
      limitResetTimer = null;
      limitedAttempts = 0;
    }, 60_000);
  });

  /**
   * A local update is anything not applied by the provider. Remote updates and the
   * initial server state carry the provider as their origin, so they never inflate
   * the unsaved count.
   */
  const onLocalUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin === provider) return;
    checkpoint.local += 1;
    publishSave();
    if (current === "connected") requestAck();
  };
  doc.doc.on("update", onLocalUpdate);

  /**
   * y-websocket has no public hook for custom frame handlers. Its provider keeps the
   * handler table as an instance field; one extra type leaves the Yjs protocol
   * untouched and is ignored by older peers.
   */
  const internals = provider as unknown as {
    messageHandlers: Array<
      (encoder: unknown, decoder: { arr: Uint8Array; pos: number }) => void
    >;
  };
  internals.messageHandlers[COMMENTS_CHANGED_MESSAGE] = () => {
    for (const listener of commentsListeners) listener();
  };
  internals.messageHandlers[VOTES_CHANGED_MESSAGE] = () => {
    for (const listener of votesListeners) listener();
  };
  internals.messageHandlers[SAVE_ACK_MESSAGE] = (_encoder, decoder) => {
    const sequence = decodeSaveAck(decoder.arr.subarray(decoder.pos - 1));
    if (sequence === null) return;
    decoder.pos += 4;
    checkpoint.acknowledged = Math.max(
      checkpoint.acknowledged,
      Math.min(sequence, checkpoint.local),
    );
    publishSave();
  };

  return {
    provider,
    awareness,
    status: () => current,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onSynced(listener) {
      syncListeners.add(listener);
      return () => syncListeners.delete(listener);
    },
    saveState,
    onSaveState(listener) {
      saveListeners.add(listener);
      return () => saveListeners.delete(listener);
    },
    onCommentsChanged(listener) {
      commentsListeners.add(listener);
      return () => commentsListeners.delete(listener);
    },
    onVotesChanged(listener) {
      votesListeners.add(listener);
      return () => votesListeners.delete(listener);
    },
    setCursor(cursor) {
      awareness.setLocalStateField("cursor", cursor);
    },
    setUser(user) {
      awareness.setLocalStateField("user", user);
    },
    disconnect() {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisible);
      }
      for (const timer of ackTimers) window.clearTimeout(timer);
      ackTimers.clear();
      if (limitTimer !== null) window.clearTimeout(limitTimer);
      if (limitResetTimer !== null) window.clearTimeout(limitResetTimer);
      doc.doc.off("update", onLocalUpdate);
      provider.destroy();
      presenceClocks.set(doc.doc, awareness.meta.get(awareness.clientID)?.clock ?? 0);
      awareness.destroy();
    },
  };
}
