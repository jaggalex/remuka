/**
 * An action is code that runs with the repository token.
 *
 * A tag can be moved; a full commit SHA cannot. Dependabot updates the pin, and the
 * pin is what a reviewer can compare against the action's own release.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = join(fileURLToPath(new URL("..", import.meta.url)), ".github", "workflows");
const FILES = readdirSync(DIR).filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"));

describe("GitHub Actions supply chain", () => {
  it("pins every action to a full commit SHA", () => {
    for (const file of FILES) {
      const text = readFileSync(join(DIR, file), "utf8");
      for (const match of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
        expect(match[1], file).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
      }
    }
  });

  /**
   * The visual baselines run in the Playwright image, whose tag is the version of
   * `@playwright/test`. A copy of that version in a workflow goes stale on every dependabot
   * bump and the image pull then asks for a tag the runner does not use (PR #11, ADR-222).
   * `scripts/linux-browser.mjs` owns the tag; the workflow must read it from there.
   */
  it("reads the visual browser image from the installed Playwright", () => {
    for (const file of FILES) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect(text, file).not.toContain("PLAYWRIGHT_VERSION");
      expect(text, file).not.toMatch(/mcr\.microsoft\.com\/playwright:v/);
    }
    expect(readFileSync(join(DIR, "ci.yml"), "utf8"), "ci.yml").toContain("linuxBrowserImage()");
  });

  /**
   * CI splits the browser scenarios between jobs (ADR-370). A part that no job runs, or a
   * total that differs between jobs, would drop scenarios and stay green.
   */
  it("runs every part of the browser scenarios, and one full gate", () => {
    const text = readFileSync(join(DIR, "ci.yml"), "utf8");
    const parts = [...text.matchAll(/^\s+command: pnpm (.+?) --shard=(\d+)\/(\d+)$/gm)];
    const total = Number(parts[0]?.[3]);
    expect(parts.map((part) => Number(part[3]))).toEqual(parts.map(() => total));
    expect(parts.map((part) => Number(part[2])).sort()).toEqual(
      Array.from({ length: total }, (_, index) => index + 1),
    );
    expect(parts.filter((part) => part[1] === "verify --e2e")).toHaveLength(1);
    expect(parts.filter((part) => part[1] === "e2e")).toHaveLength(total - 1);
    expect(text.match(/^\s+command:/gm)).toHaveLength(total);
    expect(text).toContain("${{ matrix.command }}");
    expect(text).toContain("fail-fast: false");
  });
});
