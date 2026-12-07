import { describe, expect, it } from "vitest";
import { backupDisposition, exportRequestProblem } from "./sync-export.mjs";

/**
 * The public name of a backup file (ADR-254 §4.1).
 *
 * The format id inside the file stays `remo.board`, and the import route never looks at
 * the filename, so a `.remo-backup.json` from 0.8.0 still opens. Only the suggested name
 * a person sees changes.
 */
describe("backup file name", () => {
  it("uses the public name and keeps an ASCII fallback", () => {
    expect(backupDisposition("Plan")).toBe('attachment; filename="plan.remuka-backup.json"');
    expect(backupDisposition("план-ёж")).toBe(
      `attachment; filename="board.remuka-backup.json"; filename*=UTF-8''${encodeURIComponent("план-ёж.remuka-backup.json")}`,
    );
  });

  it("never suggests the old file name", () => {
    for (const title of ["Plan", "план-ёж", "", "..."]) {
      expect(backupDisposition(title)).not.toContain(".remo-backup.json");
    }
  });
});

describe("export job request (ADR-071, ADR-337)", () => {
  it("accepts the three board scopes with either picture format", () => {
    for (const scope of ["selection", "frame", "board"]) {
      expect(exportRequestProblem(scope, "png")).toBeNull();
      expect(exportRequestProblem(scope, "pdf")).toBeNull();
    }
  });

  it("accepts the deck scope only as a PDF handout", () => {
    expect(exportRequestProblem("deck", "pdf")).toBeNull();
    // A deck is one page per slide with an explicit page size; a PNG is not that job.
    expect(exportRequestProblem("deck", "png")).toBe("BAD_FORMAT");
  });

  it("rejects an unknown scope or format", () => {
    expect(exportRequestProblem("everything", "pdf")).toBe("BAD_SCOPE");
    expect(exportRequestProblem("board", "svg")).toBe("BAD_FORMAT");
  });
});
