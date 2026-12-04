import { describe, expect, it } from "vitest";
import { defaultVersionName, formatVersionStamp, versionHeading, versionLink } from "./version";

// Local components, not an ISO string: the stamp is a local moment, so the expected text
// does not depend on the time zone the test runs in.
const DECEMBER_4 = new Date(2026, 11, 4, 15, 40);

describe("version", () => {
  it("names a version by its day and time in both languages", () => {
    expect(defaultVersionName(DECEMBER_4, "ru")).toBe("4 дек, 15:40");
    expect(defaultVersionName(DECEMBER_4, "en")).toBe("4 Dec, 15:40");
  });

  it("keeps the same shape for a single-digit hour and minute", () => {
    expect(defaultVersionName(new Date(2026, 11, 3, 9, 5), "en")).toBe("3 Dec, 09:05");
    expect(defaultVersionName(new Date(2026, 11, 3, 9, 5), "ru")).toBe("3 дек, 09:05");
  });

  it("formats a saved ISO stamp exactly like the default name", () => {
    expect(formatVersionStamp(DECEMBER_4.toISOString(), "ru")).toBe("4 дек, 15:40");
    expect(formatVersionStamp("not a date", "ru")).toBe("not a date");
  });

  it("links to the viewer and captions it", () => {
    expect(versionLink("room 1", "v/2")).toBe("/?room=room%201&version=v%2F2");
    expect(versionHeading("Согласовали MVP", "ru")).toBe("версия: Согласовали MVP (просмотр)");
    expect(versionHeading("Agreed MVP", "en")).toBe("version: Agreed MVP (view only)");
  });
});
