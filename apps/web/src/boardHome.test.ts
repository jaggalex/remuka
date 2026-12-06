import { describe, expect, it } from "vitest";
import { boardHomeLinks } from "./boardHome";

describe("board home links (ADR-336)", () => {
  it("leaves the room address for the organisation home", () => {
    expect(boardHomeLinks({ orgSlug: "studio", teamId: null })).toEqual({
      homeHref: "/?org=studio",
      teamHref: "/?org=studio",
    });
  });

  it("carries the team filter only when there is an organisation", () => {
    expect(boardHomeLinks({ orgSlug: "studio", teamId: "t1" })).toEqual({
      homeHref: "/?org=studio",
      teamHref: "/?org=studio&team=t1",
    });
    expect(boardHomeLinks({ orgSlug: undefined, teamId: "t1" })).toEqual({
      homeHref: "/",
      teamHref: "/",
    });
  });
});
