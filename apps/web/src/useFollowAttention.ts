import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { BoardConnection, Presence } from "@remo/doc";
import type { Identity } from "./identity";
import { cameraStore } from "./cameraStore";
import type { TranslationKey } from "./i18n";
import {
  autoFollow,
  followerCount,
  followReducer,
  inviteOver,
  NO_FOLLOW,
  pendingInvite,
  remoteCamera,
  stoppedByTarget,
} from "./follow";

/**
 * Follow as attention, not board state (ADR-076).
 *
 * Everyone broadcasts a viewport in awareness; a follower mirrors the target's camera, a
 * local pan pauses the mirror, and either side can stop. The hook owns only ephemeral
 * state: nothing here touches the document.
 */
export function useFollowAttention({
  presence,
  guest,
  identity,
  connection,
  allowBringEveryone,
  setNotice,
  setFollowOpen,
  t,
}: {
  /** For a guest this holds only themselves and the host of an invitation (ADR-362). */
  presence: Presence[];
  /** In by the public link alone: may follow a host, never be one. */
  guest: boolean;
  identity: Identity;
  connection: BoardConnection | null;
  allowBringEveryone: boolean;
  setNotice: (message: string) => void;
  setFollowOpen: (open: boolean) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}) {
  const [follow, dispatchFollow] = useReducer(followReducer, NO_FOLLOW);
  const [followInvite, setFollowInvite] = useState<{
    from: string;
    name?: string;
    at: number;
  } | null>(null);
  const seenInvite = useRef(0);
  const appliedCamera = useRef("");
  const followTarget = useRef(follow.target);
  useEffect(() => {
    followTarget.current = follow.paused ? null : follow.target;
  }, [follow.target, follow.paused]);

  useEffect(() => {
    const awareness = connection?.awareness;
    if (!awareness) return;
    // One broadcast per gesture, not per animation frame. The subscription replaces the
    // React dependency: BoardApp no longer re-renders on every pan (review P6).
    let timer = 0;
    const broadcast = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        awareness.setLocalStateField("camera", cameraStore.shared());
      }, 80);
    };
    broadcast();
    const unsubscribe = cameraStore.subscribe((source) => {
      // A follow-applied camera is not a local move; anything else pauses the mirror.
      if (source !== "follow" && followTarget.current) dispatchFollow({ type: "localMove" });
      if (source !== "tour") broadcast();
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [connection]);

  useEffect(() => {
    connection?.awareness?.setLocalStateField("followTo", follow.target);
  }, [follow.target, connection]);

  const targetCamera = remoteCamera(presence, follow);
  useEffect(() => {
    if (!targetCamera) {
      // A pause or a stop must not make the next frame look "already applied": the
      // target may not have moved while the follower was away.
      appliedCamera.current = "";
      return;
    }
    const key = `${targetCamera.x}/${targetCamera.y}/${targetCamera.zoom}`;
    if (key === appliedCamera.current) return;
    appliedCamera.current = key;
    cameraStore.set(targetCamera, "follow");
  }, [targetCamera?.x, targetCamera?.y, targetCamera?.zoom]);

  const targetPeer = follow.target
    ? presence.find((peer) => !peer.self && peer.sessionKey === follow.target)
    : undefined;

  // The followed person can stop the people following them.
  useEffect(() => {
    if (!follow.target || !stoppedByTarget(targetPeer, follow)) return;
    dispatchFollow({ type: "stoppedByTarget" });
    setNotice(t("follow.stoppedByThem", { name: follow.targetLabel ?? follow.target }));
  }, [targetPeer?.stopFollowersAt, follow, t]);

  // A follow cannot outlive the person it mirrors: their awareness entry is gone.
  useEffect(() => {
    if (!follow.target || targetPeer) return;
    const name = follow.targetLabel ?? follow.target;
    const timer = window.setTimeout(() => {
      dispatchFollow({ type: "targetLeft" });
      setNotice(t("follow.targetLeft", { name }));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [follow.target, follow.targetLabel, targetPeer, t]);

  const startFollow = useCallback(
    (target: string, label: string) => {
      const stopSeen = presence.find((peer) => peer.sessionKey === target)?.stopFollowersAt ?? 0;
      dispatchFollow({ type: "follow", target, label, stopSeen });
    },
    [presence],
  );

  // An unanswered card goes when its author stops everyone: accepting it would lead nowhere.
  const inviter = presence.find((peer) => peer.sessionKey === followInvite?.from);
  const withdrawn = Boolean(followInvite && inviteOver(inviter, followInvite));
  useEffect(() => {
    if (withdrawn) setFollowInvite(null);
  }, [withdrawn]);

  const invite = pendingInvite(presence, seenInvite.current);
  useEffect(() => {
    if (!invite) return;
    seenInvite.current = invite.at;
    const label = invite.name ?? invite.from;
    if (autoFollow(allowBringEveryone)) {
      startFollow(invite.from, label);
      setNotice(t("follow.autoFollowed", { name: label }));
    } else {
      setFollowInvite(invite);
    }
  }, [invite?.at, invite?.from, allowBringEveryone, t]);

  const selfKey = presence.find((peer) => peer.self)?.sessionKey ?? "";
  const myFollowers = followerCount(presence, selfKey);
  const followerNames = presence
    .filter((peer) => !peer.self && peer.followTo === selfKey)
    .map((peer) => peer.label);
  const otherPeers = presence.filter((peer) => !peer.self).length;

  const toggleFollow = useCallback(
    (target: string, label: string) => {
      if (follow.target === target) dispatchFollow({ type: "unfollow" });
      else startFollow(target, label);
    },
    [follow.target, startFollow],
  );

  // The server refuses both from a guest as well; hiding the buttons is not a control.
  const stopFollowers = useCallback(() => {
    if (guest) return;
    connection?.awareness?.setLocalStateField("stopFollowersAt", Date.now());
  }, [connection, guest]);

  const bringEveryone = useCallback(() => {
    if (guest || !selfKey) return;
    connection?.awareness?.setLocalStateField("invite", {
      from: selfKey,
      name: identity.name,
      at: Date.now(),
    });
    setFollowOpen(false);
  }, [connection, guest, identity.name, selfKey]);

  return {
    follow,
    dispatchFollow,
    startFollow,
    followInvite,
    setFollowInvite,
    myFollowers,
    followerNames,
    otherPeers,
    toggleFollow,
    stopFollowers,
    bringEveryone,
  };
}
