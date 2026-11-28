import type { CanvasPalette } from "@remo/canvas";
import { readCanvasTokens } from "@remo/ui";

/**
 * Bridge from design-system tokens to the Canvas 2D palette (ADR-078).
 *
 * Canvas cannot read CSS variables, so the tokens are resolved once here and the
 * result is passed to the painters. Read it from `document.documentElement`: the
 * theme is set there, and the product will switch themes without remounting the
 * board.
 */
export function canvasPaletteFromTokens(root: Element = document.documentElement): CanvasPalette {
  const t = readCanvasTokens(root);
  return {
    theme: root.getAttribute("data-theme") === "dark" ? "dark" : "light",
    canvas: t["bg-canvas"],
    panel: t["bg-panel"],
    raised: t["bg-raised"],
    hover: t["bg-hover"],
    textAccent: t["text-accent"],
    accent: t["accent"],
    accentSoft: t["accent-soft"],
    selectionStroke: t["selection-stroke"],
    selectionFill: t["selection-fill"],
    selectionMember: t["selection-member"],
    markBg: t["canvas-mark-bg"],
    markLine: t["canvas-mark-line"],
    danger: t["danger"],
    warning: t["state-warning"],
    success: t["state-success"],
    textOnPresence: t["text-on-presence"],
    stickerCast: t["sticker-cast"],
    stickerShade: t["sticker-shade"],
    stickerChip: t["sticker-chip"],
    stickerFoldShade: t["sticker-fold-shade"],
    stickerFoldCast: t["sticker-fold-cast"],
    raiseCast: t["canvas-raise-cast"],
    floatCast: t["canvas-float-cast"],
    objectInk: t["canvas-object-ink"],
    objectPaper: t["canvas-object-ink-text"],
    kanbanGround: t["canvas-kanban-ground"],
    paper: t["canvas-object-paper"],
    tableHead: t["canvas-table-head"],
    lineSoft: t["canvas-line-soft"],
    dangerInk: t["text-danger"],
    agent: t["agent"],
    // The pairs `.tag-<colour>` uses in boards-panel.css, so canvas and panel agree.
    tags: {
      blue: { fill: t["accent-soft"], ink: t["text-accent"] },
      green: { fill: t["success-soft"], ink: t["state-success"] },
      yellow: { fill: t["warning-soft"], ink: t["state-warning"] },
      red: { fill: t["danger-soft"], ink: t["text-danger"] },
      gray: { fill: t["bg-hover"], ink: t["text-secondary"] },
    },
  };
}
