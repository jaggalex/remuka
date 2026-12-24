import { describe, expect, it } from "vitest";
import type { Presence } from "@remo/doc";
import {
  autoFollow,
  followerCount,
  followReducer,
  NO_FOLLOW,
  pendingInvite,
  remoteCamera,
  stoppedByTarget,
} from "./follow";

const peer = (name: string, over: Partial<Presence> = {}): Presence => ({
  clientId: 1,
  sessionKey: over.sessionKey ?? name,
  accountId: null,
  name,
  handle: over.handle ?? "",
  label: over.label ?? name,
  joinedAt: 0,
  color: "#000",
  cursor: null,
  self: false,
  camera: null,
  followTo: null,
  stopFollowersAt: null,
  invite: null,
  presenting: null,
  reaction: null,
  ...over,
});

describe("follow state (ADR-076, ADR-151)", () => {
  it("follows a session and clears on unfollow", () => {
    const state = followReducer(NO_FOLLOW, {
      type: "follow",
      target: "session-a",
      label: "Alex",
    });
    expect(state).toEqual({ target: "session-a", targetLabel: "Alex", paused: false });
    expect(followReducer(state, { type: "unfollow" })).toEqual(NO_FOLLOW);
  });

  it("pauses on a local pan and resumes without losing the target", () => {
    const state = followReducer(
      { target: "session-a", targetLabel: "Alex", paused: false },
      { type: "localMove" },
    );
    expect(state).toEqual({ target: "session-a", targetLabel: "Alex", paused: true });
    expect(followReducer(state, { type: "resume" })).toEqual({
      target: "session-a",
      targetLabel: "Alex",
      paused: false,
    });
  });

  it("stops from either side: the follower or the followed session", () => {
    expect(
      followReducer(
        { target: "session-a", targetLabel: "Alex", paused: true },
        { type: "stoppedByTarget" },
      ),
    ).toEqual(NO_FOLLOW);
    expect(
      followReducer(
        { target: "session-a", targetLabel: "Alex", paused: false },
        { type: "targetLeft" },
      ),
    ).toEqual(NO_FOLLOW);
  });

  it("ignores the stop that was there when this follow began, and obeys any other", () => {
    const from = (stopSeen: number) =>
      followReducer(NO_FOLLOW, { type: "follow", target: "a", label: "Alex", stopSeen });
    const host = (stopFollowersAt: number | null) => peer("Alex", { sessionKey: "a", stopFollowersAt });
    expect(stoppedByTarget(host(100), from(100))).toBe(false);
    expect(stoppedByTarget(host(200), from(100))).toBe(true);
    // The host's clock was set back between two stops.
    expect(stoppedByTarget(host(50), from(100))).toBe(true);
    expect(stoppedByTarget(host(1), from(0))).toBe(true);
    expect(stoppedByTarget(host(null), from(100))).toBe(false);
    expect(stoppedByTarget(undefined, from(0))).toBe(false);
    // A pause does not forget what was seen.
    expect(followReducer(from(150), { type: "localMove" }).stopSeen).toBe(150);
  });

  it("does not offer an invitation that a later stop has ended", () => {
    const host = (stopFollowersAt: number | null) =>
      [peer("Alex", { sessionKey: "a", stopFollowersAt, invite: { from: "a", name: "Alex", at: 1_000 } })];
    expect(pendingInvite(host(1_500), 0, 2_000)).toBeNull();
    expect(pendingInvite(host(500), 0, 2_000)?.from).toBe("a");
    expect(pendingInvite(host(null), 0, 2_000)?.from).toBe("a");
  });

  it("mirrors the camera of the exact session, even when two share a name", () => {
    const presence = [
      peer("Alex", {
        sessionKey: "session-a",
        camera: { x: 10, y: 20, zoom: 0.5 },
      }),
      peer("Alex", {
        sessionKey: "session-b",
        label: "Alex (2)",
        camera: { x: -5, y: 7, zoom: 1 },
      }),
    ];
    expect(
      remoteCamera(presence, {
        target: "session-b",
        targetLabel: "Alex (2)",
        paused: false,
      }),
    ).toEqual({ x: -5, y: 7, zoom: 1 });
    expect(
      remoteCamera(presence, {
        target: "session-a",
        targetLabel: "Alex",
        paused: true,
      }),
    ).toBeNull();
    expect(remoteCamera(presence, NO_FOLLOW)).toBeNull();
  });

  it("counts followers per session, not per name", () => {
    const presence = [
      peer("Alex", { sessionKey: "alice", followTo: "bob-1" }),
      peer("Sam", { sessionKey: "sam", followTo: "bob-1" }),
      peer("Bob", { sessionKey: "bob-1", self: true, followTo: "bob-1" }),
      peer("Bob", { sessionKey: "bob-2", label: "Bob (2)", followTo: "bob-1" }),
    ];
    expect(followerCount(presence, "bob-1")).toBe(3);
    expect(followerCount(presence, "bob-2")).toBe(0);
  });

  it("shows a bring-everyone request once, and only while it is fresh", () => {
    const presence = [
      peer("Alex", { invite: { from: "session-a", name: "Alex", at: 5_000 } }),
    ];
    expect(pendingInvite(presence, 0, 6_000)).toEqual({
      from: "session-a",
      name: "Alex",
      at: 5_000,
    });
    expect(pendingInvite(presence, 5_000, 6_000)).toBeNull();
    expect(pendingInvite(presence, 0, 60_000)).toBeNull();
  });

  it("treats only an explicit board setting as automatic", () => {
    expect(autoFollow(true)).toBe(true);
    expect(autoFollow("1")).toBe(true);
    expect(autoFollow("true")).toBe(true);
    expect(autoFollow("")).toBe(false);
    expect(autoFollow(null)).toBe(false);
  });
});
