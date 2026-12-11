import { VISIBILITY_MARGIN, isVisible, rectsOverlap, visibleWorldRect, widgetRect, type Camera } from "@remo/canvas";
import { elevationOf, type Rect, type Widget } from "@remo/model";
import { paintBoardGround, paintBoardLayer, paintBoardObjects, type BoardPaintInput } from "./painters";

// One disposable surface per dense view. Small boards cost less to paint directly.
const MIN_WIDGETS = 128;
const PADDING = 192;
const MAX_PIXELS = 8 * 1024 * 1024;
const aligned = (n: number) => Math.abs(n - Math.round(n)) < 1e-6;

// These shapes clip their labels. At this scale their clip mark (22 CSS px),
// selection ring and ordinary stroke all fit inside the painter's 64-world-unit
// culling margin. They can safely enter the viewport from the prefetched area.
function canPrefetch(widget: Widget, input: BoardPaintInput): boolean {
  const shape = widget.shapeKind ?? "rectangle";
  return widget.type === "shape" && !widget.rotation && !elevationOf(widget) &&
    (shape === "rectangle" || shape === "round_rectangle" || shape === "ellipse") &&
    input.camera.zoom * VISIBILITY_MARGIN >= 24 && (widget.style?.strokeWidth ?? input.theme.shapeStrokeWidth) <= 8;
}

function alwaysVisible(box: Rect, visible: Rect, travel: number): boolean {
  return box.x < visible.x + visible.width - travel && box.x + box.width > visible.x + travel &&
    box.y < visible.y + visible.height - travel && box.y + box.height > visible.y + travel;
}

function contains(outer: Rect, box: Rect): boolean {
  return box.x >= outer.x && box.y >= outer.y &&
    box.x + box.width <= outer.x + outer.width && box.y + box.height <= outer.y + outer.height;
}

function fitsPhase(grid: BoardPaintInput["grid"], dpr: number, x: number, y: number): boolean {
  return aligned(x) && aligned(y) && (grid === "off" || (aligned(x / dpr) && aligned(y / dpr)));
}

interface Raster {
  canvas: HTMLCanvasElement;
  buffer: CanvasRenderingContext2D;
  camera: Camera;
  pad: number;
  // Only culling decisions that can change within the overscan need checking.
  edges: { box: Rect; included: boolean }[];
}

export class BoardPanRaster {
  private raster: Raster | null = null;
  private scene: object | null = null;
  private last: Camera | null = null;
  private dpr = 0;
  private calm = false;
  private visibleCount = 0;
  private nextDay = 0;

  invalidate(): void {
    this.scene = null;
    this.last = null;
    this.discardRaster();
  }

  private discardRaster(): void {
    if (this.raster) {
      this.raster.canvas.remove();
      this.raster.canvas.width = 0;
    }
    this.raster = null;
  }

  private paintFull(input: BoardPaintInput): void {
    // The board context survives successive frames so a new raster can take its
    // overlap from the displayed image. A canonical paint still starts from clear.
    const { ctx } = input;
    ctx.save();
    ctx.resetTransform();
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
    this.visibleCount = paintBoardLayer(input);
  }

  paint(input: BoardPaintInput, scene: object, moving: boolean, calm: boolean): void {
    const { camera, ctx, viewport } = input;
    const dpr = window.devicePixelRatio || 1;
    const width = ctx.canvas.width;
    const height = ctx.canvas.height;
    // A Retina viewport takes four times as much memory. Shrink the apron to
    // fit the remaining budget instead of disabling reuse on laptop displays.
    const maxPad = Math.floor((Math.sqrt((width - height) ** 2 + 4 * MAX_PIXELS) - width - height) / 4);
    const pad = Math.min(Math.round(PADDING * dpr), maxPad);
    // A card's overdue ink follows the local calendar even on a board left open overnight.
    if (Date.now() >= this.nextDay) {
      this.invalidate();
      this.nextDay = new Date().setHours(24, 0, 0, 0);
    }
    const previous = this.last;
    const canPan = previous && this.scene === scene && dpr === this.dpr && calm === this.calm &&
      previous.zoom === camera.zoom && (previous.x !== camera.x || previous.y !== camera.y);
    // Named group titles have their own culling rule and may overhang the group. Keep
    // them on the canonical painter until that rule can participate in raster validity.
    if (!canPan || moving || this.visibleCount < MIN_WIDGETS ||
      input.preview.size || input.dragIds.length || Object.keys(input.groupNames).length ||
      pad < 16 * dpr || !width || !height) {
      this.invalidate();
      if (!moving) {
        this.scene = scene;
        this.last = camera;
        this.dpr = dpr;
        this.calm = calm;
      }
      this.paintFull(input);
      return;
    }
    this.last = camera;

    const visible = visibleWorldRect(camera, viewport);
    let raster = this.raster;
    if (raster?.buffer.isContextLost?.()) {
      this.invalidate();
      this.paintFull(input);
      return;
    }
    let dx = raster ? (camera.x - raster.camera.x) * camera.zoom * dpr : 0;
    let dy = raster ? (camera.y - raster.camera.y) * camera.zoom * dpr : 0;
    // Glyphs require device-pixel alignment. Grid dots and hairlines also snap
    // to CSS pixels. A new series of aligned steps can start at any native phase.
    if (raster && !fitsPhase(input.grid, dpr, dx, dy)) {
      if (!fitsPhase(input.grid, dpr, (camera.x - previous.x) * camera.zoom * dpr,
        (camera.y - previous.y) * camera.zoom * dpr)) {
        this.paintFull(input);
        return;
      }
      this.invalidate();
      this.scene = scene;
      this.last = camera;
      raster = null;
    }
    if (!raster || Math.abs(dx) > pad || Math.abs(dy) > pad ||
      raster.edges.some(({ box, included }) => rectsOverlap(box, visible) !== included)) {
      raster = this.refill(input, previous, dpr, pad, visible);
      if (!raster) {
        this.paintFull(input);
        return;
      }
      dx = dy = 0;
    }
    // The source is opaque: text and translucent objects blend against the same
    // background as a native paint, with no second alpha-compositing pass.
    ctx.save();
    ctx.resetTransform();
    ctx.drawImage(raster.canvas, raster.pad + Math.round(dx), raster.pad + Math.round(dy),
      width, height, 0, 0, width, height);
    ctx.restore();
  }

  private refill(input: BoardPaintInput, previous: Camera, dpr: number, pad: number, visible: Rect): Raster | null {
    const { ctx, camera, viewport } = input;
    const { width, height } = ctx.canvas;
    const oldView = visibleWorldRect(previous, viewport);
    // When culling changes for an object with potentially overhanging ink, the
    // previous viewport cannot seed the refill. Paint directly at this camera
    // to keep the native glyph rasterisation for the whole viewport.
    if (input.widgets.some(widget =>
      !canPrefetch(widget, input) && isVisible(widget, oldView) !== isVisible(widget, visible)
    )) {
      this.discardRaster();
      return null;
    }
    const canvas = this.raster?.canvas ?? document.createElement("canvas");
    if (!this.raster) {
      // Remuka's inherited font smoothing affects Canvas glyph rasterisation in
      // Chromium on macOS. A detached canvas silently uses different antialiasing.
      canvas.style.cssText = "position:absolute;visibility:hidden;width:0;height:0;pointer-events:none";
      canvas.setAttribute("aria-hidden", "true");
      input.ctx.canvas.parentElement?.appendChild(canvas);
      canvas.addEventListener("contextlost", () => {
        if (this.raster?.canvas === canvas) this.invalidate();
      });
    }
    canvas.width = width + 2 * pad;
    canvas.height = height + 2 * pad;
    const buffer = canvas.getContext("2d");
    if (!buffer || buffer.isContextLost?.()) {
      canvas.remove();
      this.invalidate();
      return null;
    }
    buffer.setTransform(dpr, 0, 0, dpr, pad, pad);
    const edges: Raster["edges"] = [];
    const travel = pad / (dpr * camera.zoom);
    const outer = { x: visible.x - travel, y: visible.y - travel,
      width: visible.width + 2 * travel, height: visible.height + 2 * travel };
    const source = { ...input, ctx: buffer };
    const shiftX = (previous.x - camera.x) * camera.zoom * dpr;
    const shiftY = (previous.y - camera.y) * camera.zoom * dpr;
    const copyOverlap = width > 4 && height > 4 && fitsPhase(input.grid, dpr, shiftX, shiftY) &&
      Math.abs(shiftX) < width && Math.abs(shiftY) < height && !input.layouts.size;
    const interior = visibleWorldRect(previous, viewport, -VISIBILITY_MARGIN - 2 / (dpr * camera.zoom));
    let usedOverlap = false;
    this.visibleCount = 0;
    // Register the surface before painting so cleanup also covers painter failures.
    this.raster = { canvas, buffer, camera, pad, edges };
    paintBoardGround(source, pad / dpr);
    paintBoardObjects(source, (widget) => {
      const box = widgetRect(widget);
      if (!rectsOverlap(box, outer)) return false;
      const included = rectsOverlap(box, visible);
      if (included) this.visibleCount++;
      if (canPrefetch(widget, input)) {
        if (copyOverlap && contains(interior, box)) {
          usedOverlap = true;
          return false;
        }
        return true;
      }
      if (!alwaysVisible(box, visible, travel)) {
        edges.push({ box, included });
      }
      return included;
    });
    if (usedOverlap) {
      // The entire old viewport (including its original stacking order) is
      // already composited. Leave a two-device-pixel rim to the native painter.
      buffer.resetTransform();
      buffer.drawImage(ctx.canvas, 2, 2, width - 4, height - 4,
        pad + Math.round(shiftX) + 2, pad + Math.round(shiftY) + 2, width - 4, height - 4);
    }
    return this.raster;
  }
}
