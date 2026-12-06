import { describe, expect, it } from "vitest";
import { enWork } from "./i18n/en-work";
import { ruWork } from "./i18n/ru-work";
import {
  canStartExport,
  deckProgressPosition,
  deckRibbon,
  initialExportState,
} from "./exportDeckState";

describe("deck export dialog state (ADR-337)", () => {
  it("opens on the deck PDF when the panel asked for it, without a selection", () => {
    expect(
      initialExportState({ deckRequested: true, canExport: true, selectedCount: 0 }),
    ).toEqual({ scope: "deck", format: "pdf" });
  });

  it("keeps the ordinary defaults for an ordinary open", () => {
    expect(
      initialExportState({ deckRequested: false, canExport: true, selectedCount: 0 }),
    ).toEqual({ scope: "board", format: "png" });
    expect(
      initialExportState({ deckRequested: false, canExport: true, selectedCount: 2 }),
    ).toEqual({ scope: "selection", format: "png" });
    expect(
      initialExportState({ deckRequested: false, canExport: false, selectedCount: 2 }),
    ).toEqual({ scope: "selection", format: "backup" });
  });

  it("does not let a zero-slide deck start a PDF", () => {
    expect(
      canStartExport({
        status: "idle",
        format: "pdf",
        canExport: true,
        canBackup: true,
        scope: "deck",
        objectCount: 0,
        planBlocked: false,
      }),
    ).toBe(false);
    expect(
      canStartExport({
        status: "idle",
        format: "pdf",
        canExport: true,
        canBackup: true,
        scope: "deck",
        objectCount: 8,
        planBlocked: false,
      }),
    ).toBe(true);
  });

  it("keeps the progress copy on the current one-based page and the real total", () => {
    expect(deckProgressPosition({ page: 3, total: 8 }, 8)).toEqual({
      page: 3,
      total: 8,
      ratio: 3 / 8,
    });
    expect(deckProgressPosition(null, 8)).toEqual({ page: 1, total: 8, ratio: 1 / 8 });
    expect(deckProgressPosition({ page: 12, total: 8 }, 8)).toEqual({
      page: 8,
      total: 8,
      ratio: 1,
    });
  });

  it("draws one ribbon rectangle per page and marks the active one", () => {
    const ribbon = deckRibbon(8, 3);
    expect(ribbon).toHaveLength(8);
    expect(ribbon.filter((page) => page.active).map((page) => page.page)).toEqual([3]);
    expect(ribbon.filter((page) => page.done).map((page) => page.page)).toEqual([1, 2]);
    expect(ribbon[7]).toEqual({ page: 8, active: false, done: false });
  });
});

describe("deck PDF copy (BUILD-BRIEF §11)", () => {
  it("keeps the page and total in the progress line in both languages", () => {
    for (const catalogue of [ruWork, enWork]) {
      expect(catalogue["export.deckPreparingPage"]).toContain("{page}");
      expect(catalogue["export.deckPreparingPage"]).toContain("{total}");
    }
  });

  it("names the empty deck and the browser-side build in both languages", () => {
    for (const catalogue of [ruWork, enWork]) {
      expect(catalogue["export.deckNoSlides"]).not.toBe("");
      expect(catalogue["export.deckNoSlidesHint"]).not.toBe("");
      expect(catalogue["export.deckProgressHint"]).toContain("{slides}");
      expect(catalogue["export.deckProgressHint"]).toContain("{format}");
      expect(catalogue["export.deckProgressHint"]).toContain("{theme}");
    }
  });
});
