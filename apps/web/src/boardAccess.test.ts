import { describe, expect, it } from "vitest";
import { isLinkOnly } from "./boardAccess";

describe("who is a guest of the public link (ADR-362)", () => {
  it("is only the person nothing but the link lets in", () => {
    expect(isLinkOnly({ sources: ["link"] })).toBe(true);
  });

  it("is not an invited person who opened the same link", () => {
    for (const source of ["owner", "grant:user", "grant:team", "grant:org"]) {
      expect(isLinkOnly({ sources: [source] })).toBe(false);
      expect(isLinkOnly({ sources: [source, "link"] })).toBe(false);
    }
  });

  it("is nobody while the decision is missing", () => {
    for (const access of [null, undefined, { sources: [] }]) expect(isLinkOnly(access)).toBe(false);
  });
});
