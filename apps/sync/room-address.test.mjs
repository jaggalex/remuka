import { describe, expect, it } from "vitest";
import {
  addressFor,
  addressVariants,
  randomSuffix,
  RESERVED_ADDRESSES,
  transliterate,
  validateAddress,
} from "./room-address.mjs";

const zeros = () => Buffer.alloc(5, 0);

describe("room addresses (ADR-336)", () => {
  it("transliterates a Russian title into an ASCII base", () => {
    expect(transliterate("Карта фичей Remuka")).toBe("karta-fichey-remuka");
    expect(transliterate("Щука, ёж и юла")).toBe("schuka-ezh-i-yula");
    expect(transliterate("  spaced — title  ")).toBe("spaced-title");
    expect(transliterate("")).toBe("");
    expect(transliterate("🔥")).toBe("");
  });

  it("keeps the base within the readable limit and never ends in a hyphen", () => {
    const long = transliterate("а".repeat(120));
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long.endsWith("-")).toBe(false);
  });

  it("adds a five-character suffix that cannot spell a word", () => {
    expect(randomSuffix(zeros)).toBe("22222");
    expect(randomSuffix()).toMatch(/^[2-9a-hjkmnp-z]{5}$/);
  });

  it("generates a readable address and retries are different", () => {
    expect(addressFor("Карта фичей Remuka", zeros)).toBe("karta-fichey-remuka-22222");
    expect(addressFor("", zeros)).toBe("room-22222");
    expect(addressFor("Карта фичей Remuka")).not.toBe(addressFor("Карта фичей Remuka"));
  });

  it("accepts a lowercase ASCII name without edge hyphens", () => {
    expect(validateAddress("product-map")).toEqual({ ok: true, slug: "product-map" });
    expect(validateAddress("  Product-Map  ")).toEqual({ ok: true, slug: "product-map" });
    expect(validateAddress("a1b")).toEqual({ ok: true, slug: "a1b" });
  });

  it("refuses a name the owner cannot copy as typed", () => {
    expect(validateAddress("")).toMatchObject({ ok: false, code: "ADDRESS_REQUIRED" });
    expect(validateAddress("ab")).toMatchObject({ ok: false, code: "ADDRESS_TOO_SHORT" });
    expect(validateAddress("a".repeat(65))).toMatchObject({ ok: false, code: "ADDRESS_TOO_LONG" });
    expect(validateAddress("карта")).toMatchObject({ ok: false, code: "ADDRESS_CHARS" });
    expect(validateAddress("product_map")).toMatchObject({ ok: false, code: "ADDRESS_CHARS" });
    expect(validateAddress("-map")).toMatchObject({ ok: false, code: "ADDRESS_HYPHENS" });
    expect(validateAddress("map-")).toMatchObject({ ok: false, code: "ADDRESS_HYPHENS" });
    expect(validateAddress("a--b")).toMatchObject({ ok: false, code: "ADDRESS_HYPHENS" });
  });

  it("reserves routes that must never become a room", () => {
    for (const name of RESERVED_ADDRESSES) {
      expect(validateAddress(name)).toMatchObject({ ok: false, code: "ADDRESS_RESERVED" });
    }
  });

  it("proposes variants that stay inside the format", () => {
    expect(addressVariants("product-map")).toEqual([
      "product-map-2",
      "product-map-3",
      "product-map-4",
    ]);
    for (const variant of addressVariants("Карта фичей")) {
      expect(validateAddress(variant).ok).toBe(true);
    }
  });
});
