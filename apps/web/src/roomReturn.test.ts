import { beforeEach, describe, expect, it, vi } from "vitest";

function browser(path: string) {
  const store = () => {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    };
  };
  const location = { href: "", pathname: "", search: "", hash: "" };
  const go = (to: string) => {
    const url = new URL(to, "https://remuka.test");
    Object.assign(location, { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash });
  };
  go(path);
  const fake = {
    localStorage: store(), sessionStorage: store(), location,
    history: { state: null, replaceState: (_: unknown, __: string, to: string) => go(to) },
  };
  vi.stubGlobal("window", fake);
  vi.stubGlobal("location", location);
  vi.stubGlobal("localStorage", fake.localStorage);
  vi.stubGlobal("sessionStorage", fake.sessionStorage);
  return { ...fake, go };
}

describe("the way back to a room (ADR-375, UX-009)", () => {
  beforeEach(() => { vi.resetModules(); });

  it("hands the room to a new tab without its address in the link", async () => {
    const page = browser("/r/plan-ab2cd?lang=ru&secret=1");
    const { helpTarget, takeRoomHandoff } = await import("./roomReturn");
    const link = helpTarget("/help/ru/room.versions");
    expect(link).toMatchObject({ href: "/help/ru/room.versions", target: "_blank", rel: "noopener noreferrer" });
    expect(page.localStorage.getItem("remo.room.handoff")).toBeNull();
    const [first, second] = [link.handOff!(), link.handOff!()];
    expect(first).toMatch(/^\/help\/ru\/room\.versions\?from=[0-9a-f]{16}$/);
    expect(second).not.toBe(first);
    for (const href of [first, second]) {
      page.sessionStorage.removeItem("remo.room.return");
      page.go(href);
      expect(takeRoomHandoff()).toBe("plan-ab2cd");
      expect(page.location.search).toBe("");
    }
    // Both records are gone; the tab itself still knows the room.
    expect(page.localStorage.getItem("remo.room.handoff")).toBeNull();
    expect(takeRoomHandoff()).toBe("plan-ab2cd");
  });

  it("does not keep a room after the tab has opened another one", async () => {
    browser("/r/plan-ab2cd");
    const { leaveOtherRoom, rememberRoomForTab, roomOfTab } = await import("./roomReturn");
    rememberRoomForTab("plan-ab2cd");
    leaveOtherRoom("plan-ab2cd");
    expect(roomOfTab()).toBe("plan-ab2cd");
    leaveOtherRoom("other-ef3gh");
    expect(roomOfTab()).toBeNull();
  });

  it("forgets both records when the session ends, by every way out", async () => {
    const page = browser("/r/plan-ab2cd");
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, current: true })));
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("document", { cookie: "" });
    const { rememberRoomForTab } = await import("./roomReturn");
    const { api } = await import("./api");
    const { sessionsApi } = await import("./sessionsApi");
    const { requestAccountDeletion } = await import("./accountDeletionApi");
    const left = () => [page.sessionStorage.getItem("remo.room.return"), page.localStorage.getItem("remo.room.handoff")];
    for (const leave of [
      () => api.logout(),
      () => sessionsApi.revoke("here"),
      () => api.changePassword({ currentPassword: "a", newPassword: "b" }),
      () => requestAccountDeletion({ password: "a", phrase: "b" }),
    ]) {
      rememberRoomForTab("plan-ab2cd");
      page.localStorage.setItem("remo.room.handoff", JSON.stringify([{ id: "1", room: "plan-ab2cd" }]));
      await leave();
      expect(left()).toEqual([null, null]);
    }
    // Another device's session is not this tab's.
    rememberRoomForTab("plan-ab2cd");
    fetched.mockResolvedValue(new Response(JSON.stringify({ ok: true, current: false })));
    await sessionsApi.revoke("there");
    expect(left()[0]).toBe("plan-ab2cd");
    // A server that refuses does not keep the record either: the tab drops the account anyway.
    fetched.mockRejectedValue(new Error("offline"));
    await api.logout().catch(() => null);
    expect(left()).toEqual([null, null]);
  });

  it("keeps help in the same tab outside a room", async () => {
    browser("/rooms");
    const { helpTarget } = await import("./roomReturn");
    expect(helpTarget("/help/ru")).toEqual({ href: "/help/ru" });
  });

  it("never leads to another site", async () => {
    const page = browser("/help/ru?from=//evil.example");
    const { roomReturnHref, roomOfTab, takeRoomHandoff, rememberRoomForTab } = await import("./roomReturn");
    expect(roomReturnHref(takeRoomHandoff())).toBe("/");
    for (const bad of ["//evil.example", "https://evil.example", "../x", "a?b", "A", "x".repeat(65), "", "a\n"]) {
      page.sessionStorage.setItem("remo.room.return", bad);
      expect(roomOfTab(), bad).toBeNull();
      page.localStorage.setItem("remo.room.handoff", JSON.stringify([null, { id: "1", room: bad }]));
      page.go("/help/ru?from=1");
      expect(takeRoomHandoff(), bad).toBeNull();
      rememberRoomForTab(bad);
      expect(page.sessionStorage.getItem("remo.room.return")).toBeNull();
    }
    page.localStorage.setItem("remo.room.handoff", "{broken");
    page.go("/help/ru?from=1");
    expect(takeRoomHandoff()).toBeNull();
  });

  it("keeps five unopened records at most, the latest first", async () => {
    const page = browser("/r/room-0");
    const { helpTarget } = await import("./roomReturn");
    for (let i = 0; i < 14; i += 1) {
      page.go(`/r/room-${i}`);
      helpTarget("/help/ru").handOff!();
    }
    const kept = JSON.parse(page.localStorage.getItem("remo.room.handoff")!) as Array<{ room: string }>;
    expect(kept.map((entry) => entry.room)).toEqual(Array.from({ length: 5 }, (_, i) => `room-${13 - i}`));
  });
});
