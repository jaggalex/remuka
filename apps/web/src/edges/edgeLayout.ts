/**
 * Who stands where along the edges of the canvas (ADR-366).
 *
 * The rail, the zoom panel, a bottom sheet and the plate of a vote or a hint each used to
 * know only its own corner, so on a small screen they lay on each other and on new objects.
 * This file is the one answer for all of them: measured sizes in, places out. Pure numbers,
 * so the rule is tested without a browser. Everything is in pixels of the canvas area.
 */

export interface Size {
  width: number;
  height: number;
}

export interface EdgeParts {
  /** The canvas area itself. */
  surface: Size;
  /** The part of it a person sees: an on-screen keyboard covers the rest. */
  visible: { top: number; bottom: number };
  /** Natural size of the rail, with every tool shown. */
  rail: Size | null;
  hud: Size | null;
  /** A sheet where it stands now: usually on the bottom edge, but it may step to the top. */
  sheet: { left: number; right: number; top: number; height: number } | null;
  /** The voting line or the hint, as wide as one line of it wants to be. */
  plate: Size | null;
}

export interface EdgeLayout {
  rail: { top: number; maxHeight: number; scrolls: boolean };
  hud: { left: number; bottom: number };
  plate: { left: number; bottom: number };
  /** What the layers leave for objects. */
  free: { left: number; top: number; right: number; bottom: number };
}

/** The rail's own distance from the edge (`--space-3`, ADR-119 Р3). */
export const RAIL_EDGE = 12;
/** The zoom panel's and the plate's distance from the edge (`--space-4`). */
export const HUD_EDGE = 16;
/** Air between two layers. */
export const LAYER_GAP = 8;
/** History and two tools: with less than this the keyboard is ignored, not the rail. */
const RAIL_LEAST = 200;

export function edgeLayout({ surface, visible, rail, hud, sheet: anySheet, plate }: EdgeParts): EdgeLayout {
  // Only a sheet that reaches the bottom edge lifts what stands there.
  const sheet = anySheet && anySheet.top + anySheet.height >= surface.height - LAYER_GAP ? anySheet : null;
  // One that stepped to the top takes its place from the rail and from new objects there.
  const raised = anySheet && !sheet ? anySheet : null;
  const sheetUnder = (left: number, right: number) =>
    sheet && sheet.left < right && sheet.right > left ? sheet.height : 0;
  const railRight = rail ? RAIL_EDGE + rail.width : 0;

  const place = (wanted: number) => {
    const width = hud?.width ?? 0;
    // A canvas hardly wider than the panel: the margins give way before the buttons do.
    const left = Math.max(LAYER_GAP / 2, Math.min(wanted, surface.width - width - LAYER_GAP / 2));
    return { left, bottom: HUD_EDGE + (hud ? sheetUnder(left, left + width) : 0) };
  };
  let hudAt = place(HUD_EDGE);
  const railFloor = surface.height - (rail ? sheetUnder(RAIL_EDGE, railRight) : 0) - RAIL_EDGE;
  let floor = hud ? Math.min(railFloor, surface.height - hudAt.bottom - hud.height - LAYER_GAP) : railFloor;
  if (rail && hud && rail.height > floor - RAIL_EDGE) {
    // A low, wide screen: the zoom panel steps beside the rail and gives it the whole height.
    const beside = railRight + RAIL_EDGE;
    if (beside + hud.width + HUD_EDGE <= surface.width) {
      hudAt = place(beside);
      floor = railFloor;
    }
  }

  // Above the keyboard and below a raised sheet, while what is left is still a rail.
  let ceiling = RAIL_EDGE;
  const overRail = raised && raised.left < railRight && raised.right > RAIL_EDGE ? raised.top + raised.height : 0;
  const seenTop = Math.max(ceiling, visible.top + LAYER_GAP, overRail + LAYER_GAP);
  const seenFloor = Math.min(floor, visible.bottom - LAYER_GAP);
  if (seenFloor - seenTop >= RAIL_LEAST) {
    ceiling = seenTop;
    floor = seenFloor;
  }
  const room = Math.max(0, floor - ceiling);
  const railHeight = Math.min(rail?.height ?? 0, room);
  const centred = (surface.height - railHeight) / 2;
  const railTop = Math.round(Math.max(ceiling, Math.min(centred, floor - railHeight)));

  const hudTop = hud ? surface.height - hudAt.bottom - hud.height : surface.height;
  const beside = hud ? hudAt.left + hud.width + HUD_EDGE : HUD_EDGE;
  const sameRow = !plate || plate.width <= surface.width - HUD_EDGE - beside;
  const plateAt = sameRow
    ? { left: beside, bottom: HUD_EDGE + sheetUnder(beside, surface.width - HUD_EDGE) }
    : { left: rail ? railRight + RAIL_EDGE : HUD_EDGE, bottom: surface.height - hudTop + LAYER_GAP };

  const taken = Math.min(
    hudTop,
    sheet ? surface.height - sheet.height : surface.height,
    plate ? surface.height - plateAt.bottom - plate.height : surface.height,
    visible.bottom,
  );
  return {
    rail: { top: railTop, maxHeight: Math.floor(room), scrolls: Boolean(rail) && rail!.height > room + 0.5 },
    hud: hudAt,
    plate: plateAt,
    free: {
      left: railRight + (rail ? RAIL_EDGE : LAYER_GAP),
      top: Math.max(0, visible.top, raised ? raised.top + raised.height : 0) + LAYER_GAP,
      right: surface.width - LAYER_GAP,
      bottom: taken - LAYER_GAP,
    },
  };
}
