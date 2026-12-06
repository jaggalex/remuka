import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentRoom,
  currentSlug,
  guestIdentity,
  loadIdentity,
  roomAddressFromUrl,
  roomFromUrl,
  roomLink,
  saveIdentity,
  setResolvedRoom,
} from "./identity";

/** The smallest localStorage a browser-facing module needs; vitest runs in node here. */
function stubBrowser({
  search = "",
  pathname = "/",
  stored,
}: {
  search?: string;
  pathname?: string;
  stored?: unknown;
} = {}) {
  const values = new Map<string, string>();
  if (stored !== undefined) values.set("remo.identity", JSON.stringify(stored));
  const window = {
    location: { search, pathname },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  };
  vi.stubGlobal("window", window);
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setResolvedRoom(null);
});

describe("identity", () => {
  it("keeps a stored guest name for the signed-out browser", () => {
    stubBrowser({ stored: { name: "Bo", color: "#2d9bf0" } });
    expect(loadIdentity()).toMatchObject({
      name: "Bo",
      guestName: "Bo",
      override: false,
    });
  });

  it("treats ?user= as an explicit per-tab name and remembers the guest name", () => {
    stubBrowser({ search: "?user=Tester", stored: { name: "Bo", color: "#2d9bf0" } });
    expect(loadIdentity()).toMatchObject({
      name: "Tester",
      guestName: "Bo",
      override: true,
    });
  });

  it("generates a guest on a fresh browser and persists it", () => {
    const values = stubBrowser();
    const identity = loadIdentity();
    expect(identity.name).toMatch(/^Guest [0-9a-f]{4}$/);
    expect(identity.guestName).toBe(identity.name);
    expect(identity.override).toBe(false);
    expect(JSON.parse(values.get("remo.identity")!)).toMatchObject({ name: identity.name });
  });

  it("returns to the guest name and drops the test override", () => {
    expect(
      guestIdentity({
        name: "Tester",
        guestName: "Bo",
        color: "#2d9bf0",
        override: true,
      }),
    ).toMatchObject({ name: "Bo", guestName: "Bo", override: false });
  });

  it("stores the guest name with the choice", () => {
    const values = stubBrowser();
    saveIdentity({ name: "Bo", guestName: "Bo", color: "#2d9bf0" });
    expect(JSON.parse(values.get("remo.identity")!)).toEqual({
      name: "Bo",
      guestName: "Bo",
      color: "#2d9bf0",
    });
  });
});

describe("room address (ADR-336)", () => {
  it("reads the address from the path, never from ?room=", () => {
    stubBrowser({ pathname: "/r/karta-fichey-remuka-k7m4" });
    expect(roomAddressFromUrl()).toBe("karta-fichey-remuka-k7m4");

    stubBrowser({ pathname: "/r/product-map/", search: "?lang=ru" });
    expect(roomAddressFromUrl()).toBe("product-map");

    stubBrowser({ pathname: "/", search: "?room=old-id" });
    expect(roomAddressFromUrl()).toBeNull();

    stubBrowser({ pathname: "/rooms", search: "?org=studio" });
    expect(roomAddressFromUrl()).toBeNull();
  });

  it("refuses a malformed percent sequence instead of throwing", () => {
    stubBrowser({ pathname: "/r/%E0%A4%A" });
    expect(roomAddressFromUrl()).toBeNull();
  });

  it("builds the one room link spelling", () => {
    expect(roomLink("product-map")).toBe("/r/product-map");
    expect(roomLink("product map")).toBe("/r/product%20map");
  });

  it("keeps the resolved id for the API and the slug for links", () => {
    stubBrowser({ pathname: "/r/product-map" });
    setResolvedRoom({ id: "product-map-1a2b3c4d", slug: "product-map" });
    expect(roomFromUrl()).toBe("product-map-1a2b3c4d");
    expect(currentRoom()).toBe("product-map-1a2b3c4d");
    expect(currentSlug()).toBe("product-map");

    setResolvedRoom(null);
    expect(roomFromUrl()).toBeNull();
    expect(currentSlug()).toBeNull();
    expect(currentRoom()).toBe("board-main");
  });
});
