/**
 * The Linux browser container's readiness probe (ADR-222).
 *
 * Playwright 1.66 changed `/json` from JSON to plain text, which made the visual gate
 * wait 180 seconds for a server that had already started. The parser accepts both.
 */
import { describe, expect, it } from "vitest";
import { browserServerReady } from "./linux-browser.mjs";

describe("Linux browser readiness", () => {
  it("accepts the Playwright 1.65 JSON endpoint", () => {
    expect(browserServerReady('{"wsEndpointPath":"/"}')).toBe(true);
  });

  it("accepts the Playwright 1.66 plain-text endpoint", () => {
    expect(browserServerReady("Running\n")).toBe(true);
  });

  it("rejects an endpoint that is not the browser server root", () => {
    expect(browserServerReady('{"wsEndpointPath":"/other"}')).toBe(false);
  });

  it("rejects other responses", () => {
    expect(browserServerReady("")).toBe(false);
    expect(browserServerReady("<html>502 Bad Gateway</html>")).toBe(false);
  });
});
