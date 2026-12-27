import {
  connectorPath,
  DEFAULT_PALETTE,
  groundOfWidget,
  labelMetrics,
  labelPoint,
  pathPolyline,
  unionBox,
  widgetAnchor,
  widgetSideNormal,
  worldToScreen,
  noteFontSizeFor,
  textCapFor,
  textFloorFor,
  type Camera,
} from "@remo/canvas";
import {
  carriedBySelection,
  inkFor,
  hasBackSide,
  isRotatable,
  kindOf,
  scalesInBlock,
  rotatedBounds,
  routingOf,
  stickyFill,
  type ShapeKind,
  type StickySize,
  type TextMarks,
  type TextRun,
  type Widget,
} from "@remo/model";
import { currentInk } from "./object-panel/colorWindowData";
import type { CanvasPalette } from "@remo/canvas";
import type { ArrangeBarTarget } from "./ArrangeBar";
import type { ConnectorBarTarget } from "./ConnectorBar";
import type { StickyBarTarget } from "./StickyBar";
import type { NoteDirection } from "@remo/doc";
import { GATHERABLE_TYPES } from "@remo/doc";
import type { BoardSettings } from "./settings";
import type { ImageBarTarget } from "./object-panel/ImagePanel";
import type { MoreBarTarget } from "./object-panel/MoreBar";
import type { BarSubject } from "./object-panel/barSpot";
import { BAR_GAP, BAR_ROOM, COMPACT_BAR_ROOM, HANDLE_GAP, barTop } from "./canvasGeometry";
import { frameCorners, rotationFrame, rotationHandle, ROTATE_HIT_RADIUS } from "./rotationGeometry";
import { hitTolerance } from "./hitTolerance";
import { DEFAULT_FILL } from "./objectDefaults";
import { areaAt, circleOverlapsArea, type ScreenArea } from "./selection-ui/placement";

/**
 * Where the floating bars go, and what they show.
 *
 * The bars are properties of the selected object, but their coordinates are a function
 * of the camera, the viewport and the object's box — no component state. Extracting them
 * from `BoardCanvas.tsx` makes the placement testable and takes two hundred lines of
 * arithmetic out of the gesture file (ADR-055).
 */

/** The board's screen box plus the camera looking at it. */
export interface Frame {
  camera: Camera;
  viewport: { width: number; height: number };
}

/** Object-mode widths of the sticky note and free text bars. */
const TEXT_BAR_HALF = 176;
/** The arrange bar names the selection, shows the shared role, Align, grouping and More. */
/**
 * Arrange-bar widths: the toolbar grows with its content, and the placement must know
 * which one it is guessing. A shape-only selection carries the kind switch and the two
 * corner buttons; every other selection does not.
 */
const ARRANGE_BAR_WIDTH = 304;
const ARRANGE_BAR_WIDTH_SHAPES = 410;
/** The rail occupies the first 72 px including its margin. */
const BAR_LEFT_MIN = 72;

/** Follow the explicit widths of the selection bars in object-bars.css. */
function compactBarLeft(centre: number, viewport: number, width: number) {
  const barWidth = Math.min(width, viewport - 16);
  const rightLimit = viewport - barWidth - 8;
  return Math.min(rightLimit, Math.max(BAR_LEFT_MIN, centre - barWidth / 2));
}

/** Screen box of a widget, centre-anchored like the canvas is. */
function screenBox(widget: Widget, frame: Frame) {
  const { camera, viewport } = frame;
  // The described rectangle, so a bar clears a turned object at every angle.
  const box = rotatedBounds(widget);
  return {
    left: (box.x - camera.x) * camera.zoom + viewport.width / 2,
    top: (box.y - camera.y) * camera.zoom + viewport.height / 2,
    width: box.width * camera.zoom,
    height: box.height * camera.zoom,
  };
}

/** One quiet "+" on a side of the selected object (ADR-195). */
export interface EdgeContinueTarget {
  direction: NoteDirection;
  /** Top-left of the 44 px hit area, centred on the side. */
  left: number;
  top: number;
}

/**
 * The four edge targets around a selected note or shape.
 *
 * The visual disc is 24 px and the hit area 44 px, so the button is placed half its hit
 * area outside the side's midpoint. The caller draws the disc inside the button; the
 * arithmetic here is only where the hit area goes.
 */
/**
 * The 44 px hit area sits outside the edge, past the connector anchor.
 *
 * The old target was centred on the edge, so its disc and hit area covered the anchor
 * dot at `ANCHOR_GAP`: two affordances on one point, one of them invisible as a choice.
 * Moving the quiet + out keeps the anchor on the edge and the + beside it.
 */
export const EDGE_CONTINUE_OFFSET = 30;
const EDGE_HIT = 44;

export function edgeContinueTargets(
  widget: Widget,
  frame: Frame,
  /** Panels over the canvas: a "+" they would cover steps to its object, at most to its edge. */
  covers: readonly ScreenArea[] = [],
): EdgeContinueTarget[] {
  const half = EDGE_HIT / 2;
  const viewport = { x: 0, y: 0, width: frame.viewport.width, height: frame.viewport.height };
  const handles = selectionHandleTargets([widget], frame);
  const sides = [
    { direction: "left", side: "left" },
    { direction: "right", side: "right" },
    { direction: "up", side: "top" },
    { direction: "down", side: "bottom" },
  ] as const;
  // The quiet "+" sits outside the painted side, so on a turned object it turns with it.
  return sides.map(({ direction, side }) => {
    const point = widgetAnchor(widget, side);
    const normal = widgetSideNormal(widget, side);
    const screen = worldToScreen(frame.camera, viewport, point);
    let offset = EDGE_CONTINUE_OFFSET;
    const hitArea = (at = offset) => areaAt(
      screen.x + normal.x * at - half, screen.y + normal.y * at - half, EDGE_HIT, EDGE_HIT,
    );
    const onHandle = (box: ScreenArea) =>
      handles.some(({ centre, radius }) => circleOverlapsArea(centre, radius, box));
    let area = hitArea();
    // Tiny, turned objects may put a corner and the edge button almost at the same
    // screen coordinates. Give the button just enough room along the same normal.
    while (onHandle(area)) {
      offset += 1;
      area = hitArea();
    }
    const covered = (box: ScreenArea) => covers.some((cover) =>
      cover.left < box.right && cover.right > box.left && cover.top < box.bottom && cover.bottom > box.top);
    for (let nearer = offset; nearer >= 0 && covered(area); nearer -= 1) {
      const closer = hitArea(nearer);
      if (!covered(closer) && !onHandle(closer)) area = closer;
    }
    return { direction, left: area.left, top: area.top };
  });
}

/** Painted bar heights from object-bars.css: the note and shape bars, and the text bar. */
const OBJECT_BAR_HEIGHT = 51;
const TEXT_BAR_HEIGHT = 40;
/** Hit radii of the handles, as the gestures test them (`frameControlAt`). */
const CORNER_HIT = hitTolerance("corner", "mouse");

function squareAround(point: { x: number; y: number }, half: number): ScreenArea {
  return areaAt(point.x - half, point.y - half, half * 2, half * 2);
}

function selectionHandleTargets(
  widgets: readonly Widget[],
  frame: Frame,
): { centre: { x: number; y: number }; radius: number }[] {
  const rotation = widgets.some(scalesInBlock) ? rotationFrame(widgets) : null;
  if (!rotation) return [];
  const viewport = { x: 0, y: 0, ...frame.viewport };
  const toScreen = (point: { x: number; y: number }) => worldToScreen(frame.camera, viewport, point);
  const targets = frameCorners(rotation, HANDLE_GAP / frame.camera.zoom)
    .map((corner) => ({ centre: toScreen(corner), radius: CORNER_HIT }));
  if (widgets.some(isRotatable)) {
    targets.push({
      centre: toScreen(rotationHandle(rotation, frame.camera.zoom).point),
      radius: ROTATE_HIT_RADIUS,
    });
  }
  return targets;
}

/**
 * The hit areas painted around one selected object (T322): the edge "+" (ADR-195), the
 * rotation handle (ADR-271) and the resize corners (ADR-211). A floating bar is placed
 * against these, not against a reserve that guesses them: the fixed 84 px reserve was
 * right until T18 moved the top "+" out for the rotation handle, and then the bar
 * covered that "+" on every note and shape. Nothing is drawn while the text is edited
 * or on a locked object, so there is nothing to clear.
 */
export function selectionControlAreas(widget: Widget, frame: Frame, editing: boolean): ScreenArea[] {
  if (editing || widget.locked) return [];
  const areas = selectionHandleTargets([widget], frame)
    .map(({ centre, radius }) => squareAround(centre, radius));
  if (widget.type === "sticky_note" || widget.type === "shape") {
    for (const target of edgeContinueTargets(widget, frame)) {
      areas.push(areaAt(target.left, target.top, EDGE_HIT, EDGE_HIT));
    }
  }
  return areas;
}

/**
 * `barTop` for a bar that must also clear the controls around the object (T322).
 *
 * Only the areas under the bar's own span count. They widen the box the bar is placed
 * against, so "above" lands a `BAR_GAP` over the highest control and "below" a gap under
 * the lowest one. The bar never comes closer than the old reserve, so an object with
 * nothing around it keeps today's placement.
 */
export function clearBarTop(
  box: { top: number; height: number },
  areas: readonly ScreenArea[],
  viewport: { height: number },
  span: { left: number; width: number },
  paintedHeight: number,
  room = BAR_ROOM,
): number {
  const under = areas.filter((area) => area.right > span.left && area.left < span.left + span.width);
  const top = Math.min(box.top, ...under.map((area) => area.top));
  const bottom = Math.max(box.top + box.height, ...under.map((area) => area.bottom));
  const reserve = Math.max(room - (box.top - top), paintedHeight + BAR_GAP);
  const preferred = barTop({ top, height: bottom - top }, viewport, reserve, paintedHeight);
  const clear = (at: number) => under.every((area) => at >= area.bottom || at + paintedHeight <= area.top);
  if (clear(preferred)) return preferred;
  // A large selection can fill the viewport. Fit the bar in the closest gap
  // between real hit areas when there is no space over or under the object.
  const lowest = viewport.height - paintedHeight - 8;
  return [8, lowest, ...under.flatMap((area) => [area.top - paintedHeight, area.bottom])]
    .filter((at) => at >= 8 && at <= lowest && clear(at))
    .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))[0] ?? preferred;
}

/** The note/shape bar: colour, text and size controls for the object itself. */
export function noteBarTarget(args: {
  widget: Widget;
  frame: Frame;
  settings: BoardSettings;
  marks: TextMarks | null;
  editing?: boolean;
  /** The canvas palette, for the ground of a caption (ADR-273). */
  palette?: CanvasPalette;
  resolve?: (id: string) => Widget | undefined;
}): StickyBarTarget | null {
  const { widget, frame, settings, marks } = args;
  if (widget.type !== "sticky_note" && widget.type !== "text" && widget.type !== "shape") {
    return null;
  }

  const screen = screenBox(widget, frame);
  const centre = screen.left + screen.width / 2;
  const viewportWidth = frame.viewport.width;
  let barWidth = TEXT_BAR_HALF * 2;
  if (args.editing) barWidth = 298;
  else if (widget.type === "shape") barWidth = viewportWidth <= 480 ? 296 : 306;
  else if (widget.type === "sticky_note") barWidth = 382;
  const left = compactBarLeft(centre, viewportWidth, barWidth);
  const paintedHeight =
    args.editing || widget.type === "text" ? TEXT_BAR_HEIGHT : OBJECT_BAR_HEIGHT;
  const placement = {
    left,
    top: clearBarTop(
      screen,
      selectionControlAreas(widget, frame, Boolean(args.editing)),
      frame.viewport,
      { left, width: Math.min(barWidth, viewportWidth - 16) },
      paintedHeight,
    ),
  };

  const runs: TextRun[] = widget.runs?.length
    ? widget.runs
    : [{ text: widget.content ?? widget.title ?? "" }];
  const autoSize =
    noteFontSizeFor(
      runs,
      widget.width,
      widget.height,
      textCapFor(widget, settings.notes.fontCap),
      undefined,
      textFloorFor(widget),
      settings.text.fontFamily,
    ) ?? 16;

  const fill =
    widget.type === "sticky_note"
      ? stickyFill(widget.style?.fillColor)
      : (widget.style?.fillColor ?? DEFAULT_FILL);
  // The surface the bar's warning is measured against: the sheet's own fill, or the
  // canvas/frame body for a caption with no fill (ADR-273 §2.3).
  const palette = args.palette ?? DEFAULT_PALETTE;
  const ground = groundOfWidget(widget, palette, { resolve: args.resolve });

  const side = widget.side ?? "front";
  return {
    id: widget.id,
    kind:
      widget.type === "shape"
        ? ("shape" as const)
        : widget.type === "text"
          ? ("text" as const)
          : ("note" as const),
    rect: screen,
    placement,
    fillColor: widget.style?.fillColor,
    textColor: widget.type === "text" ? widget.style?.color : widget.style?.textColor,
    ink: inkFor(
      widget.type === "sticky_note" || widget.type === "shape" ? fill : ground,
      widget.type === "text" ? widget.style?.color : widget.style?.textColor,
    ).color,
    ground,
    strokeColor: widget.style?.strokeColor,
    strokeWidth: widget.style?.strokeWidth,
    strokeStyle: widget.style?.strokeStyle,
    shapeKind: widget.type === "shape" ? (widget.shapeKind ?? "rectangle") : undefined,
    size: (widget.style?.stickySize ?? "M") as StickySize,
    fontSize: widget.style?.fontSize ?? null,
    autoSize,
    align: widget.style?.textAlign ?? "center",
    vAlign: widget.style?.textVAlign ?? "middle",
    marks,
    ...(side === "back"
      ? widget.backLines?.length
        ? { lines: widget.backLines }
        : {}
      : widget.lines?.length
        ? { lines: widget.lines }
        : {}),
    richBlocks: kindOf(widget.type).richBlocks,
    editable: !widget.locked,
    side,
    frontVisual: widget.frontVisual,
    hasBack: hasBackSide(widget),
  };
}

/**
 * The arrange bar: two or more selected objects.
 *
 * Groups count once — aligning a group must not collapse it into a column. The bar still
 * appears for a pair of connectors, where there is nothing to align but the shared line
 * colour and Delete apply (ADR-120); `canArrange` says whether Align and Distribute do.
 */
/** Where the section's answer command goes: above the selected section. */
export function sectionAnswersTarget(args: {
  widget: Widget;
  frame: Frame;
}): { left: number; top: number } | null {
  const { widget, frame } = args;
  if (widget.type !== "frame") return null;
  const screen = screenBox(widget, frame);
  return {
    left: Math.max(8, Math.min(screen.left, frame.viewport.width - 24)),
    top: barTop(screen, frame.viewport, BAR_ROOM, 39),
  };
}

export function arrangeBarTarget(args: {
  selectedIds: readonly string[];
  frame: Frame;
  resolve: (id: string) => Widget | undefined;
}): ArrangeBarTarget | null {
  const { selectedIds, frame, resolve } = args;
  if (selectedIds.length < 2) return null;

  const selected = selectedIds
    .map((id) => resolve(id))
    .filter((widget): widget is Widget => Boolean(widget));
  if (selected.length < 2) return null;

  const units = new Set<string>();
  const ids = new Set(selectedIds);
  /** What the bar is about, an object in a table cell included: the cell places it. */
  const things = new Set<string>();
  for (const widget of selected) {
    if (widget.type === "card" || widget.type === "connector") continue;
    // Only what its own chosen section carries is not a thing of its own (ADR-364 §7).
    if (carriedBySelection(widget, ids, resolve)) continue;
    const unit = widget.groupId ?? widget.id;
    things.add(unit);
    if (!widget.cell) units.add(unit);
  }
  const allConnectors = selected.every((widget) => widget.type === "connector");
  // One group has nothing to arrange, but Ungroup is on this bar; a pair of lines has a
  // shared colour.
  const wholeGroup = selected.every((widget) => widget.groupId && widget.groupId === selected[0]!.groupId);
  if (things.size < 2 && !wholeGroup && !allConnectors) return null;

  const boxes = selected.map((widget) => rotatedBounds(widget));
  const box = unionBox(boxes);
  if (!box) return null;

  const left = frame.viewport.width / 2 + (box.x - frame.camera.x) * frame.camera.zoom;
  const top = frame.viewport.height / 2 + (box.y - frame.camera.y) * frame.camera.zoom;
  const width = box.width * frame.camera.zoom;
  const height = box.height * frame.camera.zoom;

  const counts = new Map<string, number>();
  for (const widget of selected) counts.set(widget.type, (counts.get(widget.type) ?? 0) + 1);

  // The kind switch belongs to a selection made only of shapes; a mixed selection has
  // no single type to change, so the item is hidden rather than disabled (ADR-271).
  const allShapes = selected.every((widget) => widget.type === "shape");
  const shapeKinds: ShapeKind[] = allShapes
    ? selected.map((widget) => widget.shapeKind ?? "rectangle")
    : [];

  const barWidth = shapeKinds.length ? ARRANGE_BAR_WIDTH_SHAPES
    : frame.viewport.width <= 480 ? 292 : ARRANGE_BAR_WIDTH;
  const barLeft = compactBarLeft(left + width / 2, frame.viewport.width, barWidth);
  const areas = selectionHandleTargets(selected, frame)
    .map(({ centre, radius }) => squareAround(centre, radius));
  return {
    units: units.size,
    objects: selected.length,
    canArrange: units.size >= 2,
    canGather: selected.filter((widget) => GATHERABLE_TYPES.has(widget.type)).length >= 2,
    shapeKinds,
    types: [...counts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    colour: commonColour(selected),
    placement: {
      left: barLeft,
      top: clearBarTop({ top, height }, areas, frame.viewport, {
        left: barLeft, width: Math.min(barWidth, frame.viewport.width - 16),
      }, OBJECT_BAR_HEIGHT, COMPACT_BAR_ROOM),
    },
  };
}

/**
 * The one colour role a multi-selection shares, or null when it shares none.
 *
 * Fill is the role of notes and shapes, the line colour is the role of connectors; a
 * selection that mixes a note with a line has no common role, so the bar offers no colour
 * rather than writing to half of the selection. "Mixed" is a state, not a value: it says
 * the objects disagree instead of pretending one of them is common (ADR-120).
 */
export function commonColour(
  widgets: readonly Widget[],
): { role: "fill" | "line"; value: string; mixed: boolean } | null {
  if (widgets.length === 0) return null;
  if (widgets.every((widget) => widget.type === "connector")) {
    // An absent colour is Auto, its own state: comparing it with a stored hex says the
    // selection does not share one colour, which is the honest answer (ADR-273).
    const values = widgets.map((widget) => currentInk(widget.style?.strokeColor) ?? "");
    return { role: "line", value: values[0]!, mixed: new Set(values).size > 1 };
  }
  if (widgets.every((widget) => widget.type === "sticky_note" || widget.type === "shape")) {
    const values = widgets.map((widget) =>
      (widget.type === "sticky_note"
        ? stickyFill(widget.style?.fillColor)
        : (widget.style?.fillColor ?? DEFAULT_FILL)
      ).toLowerCase(),
    );
    return { role: "fill", value: values[0]!, mixed: new Set(values).size > 1 };
  }
  return null;
}

/**
 * The connector bar: just above the line's own bounding box.
 *
 * The box is measured from the *path*, not from the widget's stored rectangle: a curve
 * leaves the chord behind, and a bar floating over the chord would be pointing at empty
 * space (ADR-042).
 */
export function connectorBarTarget(args: {
  widget: Widget;
  frame: Frame;
  settings: BoardSettings;
  resolve: (id: string) => Widget | undefined;
  palette?: CanvasPalette;
}): ConnectorBarTarget | null {
  const { widget, frame, settings, resolve } = args;
  const palette = args.palette ?? DEFAULT_PALETTE;
  if (widget.type !== "connector" || widget.locked) return null;

  const path = connectorPath(widget, resolve, {
    max: settings.connectors.stubMax,
    ratio: settings.connectors.stubRatio,
  });
  if (!path) return null;

  const points = pathPolyline(path);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const { camera, viewport } = frame;
  // A multi-line label grows above the line; the bar must clear the chip, not the path
  // (ADR-213), or it covers the first line of the text it edits.
  const label = widget.content?.trim();
  const chip = label
    ? labelMetrics(label, widget.style?.fontSize ?? 13, settings.text.fontFamily)
    : null;
  const left = viewport.width / 2 + (Math.min(...xs) - camera.x) * camera.zoom;
  const right = viewport.width / 2 + (Math.max(...xs) - camera.x) * camera.zoom;
  const screenY = (worldY: number) => viewport.height / 2 + (worldY - camera.y) * camera.zoom;
  const top = screenY(Math.min(...ys));
  const bottom = screenY(Math.max(...ys));
  let placementTop: number;
  if (chip) {
    const anchorY = screenY(labelPoint(path, widget.labelAt).y);
    // render.ts paints a 1.5 screen-pixel outline centred on the chip boundary.
    const halfHeight = chip.height * camera.zoom / 2 + 0.75;
    const chipTop = anchorY - halfHeight;
    const chipBottom = anchorY + halfHeight;
    const unionTop = Math.min(top, chipTop);
    // The 51px outlined strip and its 3px hard shadow stay the same size at every zoom.
    const paintedHeight = 51 + 3;
    const place = (start: number, end: number) =>
      barTop({ top: start, height: end - start }, viewport, paintedHeight + BAR_GAP, paintedHeight);
    placementTop = place(unionTop, Math.max(bottom, chipBottom));
    if (placementTop + paintedHeight + BAR_GAP > chipTop && placementTop < chipBottom + BAR_GAP) {
      // A long path may cross both viewport edges. Keep its label clear whenever possible.
      placementTop = place(chipTop, chipBottom);
    }
  } else {
    placementTop = barTop({ top, height: bottom - top }, viewport, COMPACT_BAR_ROOM);
  }
  const centre = (left + right) / 2;
  const hasLabel = Boolean(widget.content?.trim());
  return {
    id: widget.id,
    placement: {
      left: compactBarLeft(centre, viewport.width, viewport.width <= 480 ? 290 : 302),
      top: placementTop,
    },
    routing: routingOf(widget),
    strokeStyle: widget.style?.strokeStyle ?? "normal",
    strokeWidth: widget.style?.strokeWidth ?? 2,
    // Auto is the strong ladder of the canvas ground; the sample shows what is painted.
    strokeColor: inkFor(palette.canvas, widget.style?.strokeColor, "lineStrong").color,
    strokeColorStored: widget.style?.strokeColor,
    ground: palette.canvas,
    arrow: widget.arrow ?? "none",
    hasLabel,
    fontSize: widget.style?.fontSize ?? null,
    textColor: widget.style?.textColor,
    ink: inkFor(palette.paper, widget.style?.textColor).color,
  };
}

/** The world box of a selection. A line counts by its path, with its label. */
function selectionBox(
  selected: readonly Widget[],
  settings: BoardSettings,
  resolve: (id: string) => Widget | undefined,
) {
  return unionBox(selected.flatMap((widget) => {
    if (widget.type !== "connector") return [rotatedBounds(widget)];
    const path = connectorPath(widget, resolve, {
      max: settings.connectors.stubMax,
      ratio: settings.connectors.stubRatio,
    });
    if (!path) return [];
    const label = widget.content?.trim();
    const chip = label && labelMetrics(label, widget.style?.fontSize ?? 13, settings.text.fontFamily);
    if (!chip) return [boundsOfPoints(pathPolyline(path))];
    const at = labelPoint(path, widget.labelAt);
    return [
      boundsOfPoints(pathPolyline(path)),
      { x: at.x - chip.width / 2, y: at.y - chip.height / 2, width: chip.width, height: chip.height },
    ];
  }));
}

/** What the bar of this selection must leave in sight (ADR-365 §7). */
export function barSubject(args: {
  selectedIds: readonly string[];
  frame: Frame;
  settings: BoardSettings;
  resolve: (id: string) => Widget | undefined;
}): BarSubject | undefined {
  const { selectedIds, frame, settings, resolve } = args;
  const { camera, viewport } = frame;
  const selected = selectedIds.map(resolve).filter((widget): widget is Widget => Boolean(widget));
  const box = selectionBox(selected, settings, resolve);
  if (!box) return undefined;
  return {
    object: areaAt(
      (box.x - camera.x) * camera.zoom + viewport.width / 2,
      (box.y - camera.y) * camera.zoom + viewport.height / 2,
      box.width * camera.zoom, box.height * camera.zoom,
    ),
    controls: selected.length === 1
      ? selectionControlAreas(selected[0]!, frame, false)
      : selectionHandleTargets(selected, frame).map(({ centre, radius }) => squareAround(centre, radius)),
  };
}

/** `⋯`, «Select several» and a sticker's other side, 44 px each on a finger's screen. */
const MORE_BAR_WIDTH = 156;

/** The bar of a selection that has none of its own: beside the whole selection (ADR-364 §2). */
export function moreBarTarget(args: {
  selectedIds: readonly string[];
  frame: Frame;
  settings: BoardSettings;
  resolve: (id: string) => Widget | undefined;
  /** Bars and strips that already stand over the board. */
  taken?: readonly ScreenArea[];
}): MoreBarTarget | null {
  const { selectedIds, frame, settings, resolve } = args;
  const selected = selectedIds.map(resolve).filter((widget): widget is Widget => Boolean(widget));
  const sole = selected.length === 1 ? selected[0]! : undefined;
  const box = selectionBox(selected, settings, resolve);
  if (!box) return null;
  const { camera, viewport } = frame;
  const top = (box.y - camera.y) * camera.zoom + viewport.height / 2;
  const left = compactBarLeft(
    (box.x + box.width / 2 - camera.x) * camera.zoom + viewport.width / 2, viewport.width, MORE_BAR_WIDTH,
  );
  const points = sole?.type === "card" ? 16 : 0;
  const areas = selected.length === 1
    ? selectionControlAreas(selected[0]!, frame, false)
    : selectionHandleTargets(selected, frame).map(({ centre, radius }) => squareAround(centre, radius));
  return {
    id: selectedIds.join(" "),
    peek: Boolean(sole && sole.type === "sticky_note" && hasBackSide(sole)),
    placement: {
      left,
      // A card has no handles to clear, but its connector points stand on its edges.
      top: clearBarTop({ top: top - points, height: box.height * camera.zoom + 2 * points }, [...areas, ...(args.taken ?? [])],
        viewport, { left, width: MORE_BAR_WIDTH }, OBJECT_BAR_HEIGHT, COMPACT_BAR_ROOM),
    },
  };
}

function boundsOfPoints(points: readonly { x: number; y: number }[]) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Image toolbar width in images.css, clamped to the available canvas on narrow screens. */
const IMAGE_BAR_WIDTH = 416;

export function imageBarTarget(args: {
  widget: Widget;
  frame: Frame;
}): ImageBarTarget | null {
  const { widget, frame } = args;
  if (widget.type !== "image") return null;
  const screen = screenBox(widget, frame);
  return {
    id: widget.id,
    rect: screen,
    placement: {
      left: compactBarLeft(screen.left + screen.width / 2, frame.viewport.width, IMAGE_BAR_WIDTH),
      top: barTop(screen, frame.viewport, COMPACT_BAR_ROOM),
    },
    x: widget.x,
    y: widget.y,
    width: widget.width,
    alt: widget.alt,
    fileId: widget.fileId,
    naturalWidth: widget.naturalWidth,
    naturalHeight: widget.naturalHeight,
    locked: Boolean(widget.locked),
  };
}
