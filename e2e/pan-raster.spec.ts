import { expect, test, type Page } from "@playwright/test";
import { freshBoard, seedObject, settleCamera } from "./helpers";

type Camera = { x: number; y: number; zoom: number };
type Point = { x: number; y: number };
type Frame = Point & { width: number; height: number };
type FrameCorner = { frame: Frame; right?: boolean; bottom?: boolean; label?: boolean };
type ContourTolerance = { corners: FrameCorner[]; pixels: number; delta: number; onlyAt1x?: boolean };
type PanWindow = Window & {
  __remo: { camera: Camera; widgets: Array<{ id: string; style?: { fillColor?: string } }> };
  __pan: {
    paints: number;
    copies: number;
    bitmap(): ImageData;
    before: ImageData | null;
  };
};
const camera = (page: Page) => page.evaluate(() => (window as PanWindow).__remo.camera);
const nextPaint = (page: Page) => page.evaluate(() =>
  new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
);

/** Repaint identical content at the same camera. A font-load notification invalidates all text pixels. */
async function compareWithFullPaint(page: Page, step: string, tolerance?: ContourTolerance) {
  const before = await page.evaluate(() => {
    const state = (window as PanWindow).__pan;
    state.before = state.bitmap();
    const previous = state.paints;
    document.fonts.dispatchEvent(new Event("loadingdone"));
    return previous;
  });
  await page.waitForFunction(count => (window as PanWindow).__pan.paints > count, before);
  const difference = await page.evaluate(tolerance => {
    const probe = (window as PanWindow).__pan;
    const actual = probe.before!;
    const full = probe.bitmap();
    probe.before = null;
    let pixels = 0;
    let maxChannel = 0;
    let overFour = 0;
    let overSixteen = 0;
    let outsideContour = 0;
    const dpr = devicePixelRatio;
    const camera = (window as PanWindow).__remo.camera;
    const scale = camera.zoom * dpr;
    const allowance = tolerance?.onlyAt1x && dpr !== 1 ? undefined : tolerance;
    const arcs = (allowance?.corners ?? []).map(({ frame, right, bottom, label }) => {
      const sx = right ? -1 : 1;
      const sy = bottom ? -1 : 1;
      const edgeX = full.width / 2 + (frame.x - sx * frame.width / 2 - camera.x) * scale;
      const edgeY = full.height / 2 + (frame.y - sy * frame.height / 2 - camera.y - (label ? 22 : 0)) * scale;
      const radius = (label ? 8 : 18) * scale;
      return { x: edgeX + sx * radius, y: edgeY + sy * radius, sx, sy, radius };
    });
    const onContour = (x: number, y: number) => arcs.some(arc => {
      const rx = (x - arc.x) * arc.sx;
      const ry = (y - arc.y) * arc.sy;
      const antialias = 1.5 * dpr + 1;
      return rx <= antialias && ry <= antialias && Math.abs(Math.hypot(rx,ry) - arc.radius) <= antialias;
    });
    for (let i = 0; i < full.data.length; i += 4) {
      let difference = 0;
      for (let c = 0; c < 4; c++) difference = Math.max(difference, Math.abs(actual.data[i+c]! - full.data[i+c]!));
      if (difference) pixels++;
      if (difference > 4) overFour++;
      if (difference > 16) overSixteen++;
      maxChannel = Math.max(maxChannel, difference);
      if (allowance && difference) {
        const x = (i / 4) % full.width + 0.5;
        const y = Math.floor(i / 4 / full.width) + 0.5;
        if (actual.data[i+3] !== full.data[i+3] || !onContour(x, y)) outsideContour++;
      }
    }
    const png = (data: ImageData) => {
      const canvas = document.createElement("canvas");
      canvas.width = data.width;
      canvas.height = data.height;
      canvas.getContext("2d")!.putImageData(data, 0, 0);
      return canvas.toDataURL("image/png").split(",")[1]!;
    };
    const maxPixels = allowance?.pixels ?? 0;
    const maxDelta = allowance?.delta ?? 0;
    const failed = pixels > maxPixels || maxChannel > maxDelta || outsideContour !== 0;
    return { pixels, maxChannel, overFour, overSixteen, outsideContour, maxPixels, maxDelta,
      actual: failed ? png(actual) : null, full: failed ? png(full) : null };
  }, tolerance);
  const { actual, full, maxPixels, maxDelta, ...metrics } = difference;
  for (const [kind, image] of [["panned",actual], ["full",full]] as const) {
    if (image) await test.info().attach(`${step}-${kind}`, { body: Buffer.from(image,"base64"), contentType: "image/png" });
  }
  const details = `${step}: ${JSON.stringify(metrics)}`;
  if (metrics.pixels) console.log(details);
  expect.soft(metrics.pixels, details).toBeLessThanOrEqual(maxPixels);
  expect.soft(metrics.maxChannel, details).toBeLessThanOrEqual(maxDelta);
  expect.soft(metrics.outsideContour, details).toBe(0);
}

test.use({ reducedMotion: "reduce", viewport: { width: 1120, height: 760 } });

async function checkDensePan(page: Page) {
  await page.addInitScript(() => localStorage.setItem("remo.settings", JSON.stringify({ grid: { style: "lines" } })));
  const { boardId } = await freshBoard(page, "pan-raster", { template: "empty" });
  await settleCamera(page);
  const start = await camera(page);
  const box = (await page.locator("canvas.layer.board").boundingBox())!;
  const world = (dx: number, dy: number) => ({ x: start.x + dx / start.zoom, y: start.y + dy / start.zoom });
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 12; col++) {
      await seedObject(page, boardId, {
        type: "shape", ...world((col - 5.5) * 31, (row - 5.5) * 23),
        width: 28 / start.zoom, height: 19 / start.zoom, content: `Pan${row}-${col}`,
      });
    }
  }
  const overlap = { ...world(62, 212), width: 146 / start.zoom, height: 70 / start.zoom };
  const frame = await seedObject(page, boardId, { type: "frame", ...overlap, title: "Overlap" });
  for (const [offset, color] of [[43, "#d5416880"], [76, "#1c7bb880"]] as const) {
    await seedObject(page, boardId, {
      type: "shape", parentId: frame, ...world(offset, 212), width: 72 / start.zoom, height: 38 / start.zoom,
      style: { fillColor: color },
    });
  }
  // The frame's label may overhang its box. This frame crosses the culling boundary
  // after the two small pans, exercising the rebuild as well as prefetched shapes.
  const edgeFrame = { ...world(box.width / 2 + 98, -96), width: 100 / start.zoom, height: 75 / start.zoom };
  await seedObject(page, boardId, { type: "frame", ...edgeFrame, title: "Right edge" });
  const marker = async (x: number, y: number) => {
    const point = world(x,y);
    const id = await seedObject(page, boardId, {
      type: "shape", ...point, width: 18 / start.zoom, height: 18 / start.zoom,
      style: { fillColor: "#3d965a" },
    });
    return { ...point, id };
  };
  const right = await marker(box.width / 2 + 34, 20);
  const left = await marker(-box.width / 2 - 34, 20);
  const bottom = await marker(20, box.height / 2 + 34);
  const top = await marker(20, -box.height / 2 - 34);
  const centre = await marker(-230, 120);
  await page.waitForFunction(id => (window as PanWindow).__remo.widgets.some(widget => widget.id === id), centre.id);
  expect(await camera(page)).toEqual(start);
  await page.evaluate(() => document.fonts.ready);
  const pointer = { x: box.x + box.width / 2 + 260, y: box.y + box.height / 2 - 140 };
  await page.mouse.move(pointer.x, pointer.y);
  await nextPaint(page);

  await page.evaluate(() => {
    const board = document.querySelector<HTMLCanvasElement>("canvas.layer.board")!;
    const readback = document.createElement("canvas");
    readback.width = board.width;
    readback.height = board.height;
    const ctx = readback.getContext("2d", { willReadFrequently: true })!;
    const probe: PanWindow["__pan"] = (window as PanWindow).__pan = {
      paints: 0, copies: 0, before: null,
      bitmap() {
        ctx.drawImage(board, 0, 0);
        return ctx.getImageData(0, 0, board.width, board.height);
      },
    };
    const prototype = CanvasRenderingContext2D.prototype;
    const fillText = prototype.fillText;
    prototype.fillText = function(text,x,y,maxWidth) {
      if (text.startsWith("Pan")) probe.paints++;
      if (maxWidth === undefined) fillText.call(this,text,x,y);
      else fillText.call(this,text,x,y,maxWidth);
    };
    const drawImage = prototype.drawImage;
    prototype.drawImage = function(...args: Parameters<typeof drawImage>) {
      if (this.canvas === board) probe.copies++;
      drawImage.apply(this, args);
    };
  });
  const counts = () => page.evaluate(() => {
    const { copies, paints } = (window as PanWindow).__pan;
    return { copies, paints };
  });
  const pan = async (dx: number, dy: number) => {
    const previous = await camera(page);
    pointer.x -= dx;
    pointer.y -= dy;
    await page.mouse.move(pointer.x, pointer.y);
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(previous.x + dx / previous.zoom, 6);
    await expect.poll(async () => (await camera(page)).y).toBeCloseTo(previous.y + dy / previous.zoom, 6);
    await nextPaint(page);
  };
  const colorAt = (point: Point) => page.evaluate(({x,y}) => {
    const canvas = document.querySelector<HTMLCanvasElement>("canvas.layer.board")!;
    const rect = canvas.getBoundingClientRect();
    const { __remo, __pan } = window as PanWindow;
    const px = Math.floor((rect.width / 2 + (x - __remo.camera.x) * __remo.camera.zoom) * canvas.width / rect.width);
    const py = Math.floor((rect.height / 2 + (y - __remo.camera.y) * __remo.camera.zoom) * canvas.height / rect.height);
    const data = __pan.bitmap().data;
    return Array.from(data.slice((py * canvas.width + px)*4, (py * canvas.width + px)*4 + 3));
  }, point);

  await page.mouse.down({ button: "middle" });
  await pan(8,4);
  const warm = await counts();
  await pan(8,4);
  const reuse = await counts();
  await compareWithFullPaint(page, "consecutive integer pans");
  const beforeEdge = await counts();
  await pan(48,48);
  const atEdge = await counts();
  expect(atEdge.paints).toBeGreaterThan(beforeEdge.paints);
  expect(atEdge.copies).toBe(beforeEdge.copies);
  expect(await colorAt(right)).toEqual([61,150,90]);
  expect(await colorAt(bottom)).toEqual([61,150,90]);
  await compareWithFullPaint(page, "objects entering through the right and bottom edges");
  await pan(-128,-112);
  expect(await colorAt(left)).toEqual([61,150,90]);
  expect(await colorAt(top)).toEqual([61,150,90]);
  await compareWithFullPaint(page, "objects entering through the left and top edges");
  await pan(8,0);
  await pan(244,0);
  await compareWithFullPaint(page, "crossing the cached margin and rebuilding the unseen strip", {
    corners: [{ frame: overlap }, { frame: edgeFrame, right: true }], pixels: 2, delta: 1, onlyAt1x: true,
  });
  await pan(-252,0);

  const changed = await page.request.post(`/api/boards/${boardId}/commands`, {
    headers: { "Idempotency-Key": "recolor-pan-marker" },
    data: { command: "board.item.update", input: { id: centre.id, patch: { style: {fillColor:"#9249d8"} } } },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await expect.poll(() => colorAt(centre)).toEqual([146,73,216]);
  await pan(8,4);
  await compareWithFullPaint(page, "pan after an object changes");

  await page.mouse.up({ button: "middle" });
  await page.keyboard.down("Control");
  await page.mouse.wheel(0,-40);
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(start.zoom);
  await nextPaint(page);
  await compareWithFullPaint(page, "zoomed camera");
  await page.mouse.wheel(0,40);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(start.zoom, 8);
  await page.mouse.down({ button: "middle" });
  await pan(56,52);
  expect((await camera(page)).x).toBeCloseTo(start.x, 6);
  expect((await camera(page)).y).toBeCloseTo(start.y, 6);
  expect(await colorAt(centre)).toEqual([146,73,216]);
  await compareWithFullPaint(page, "return to the original camera", {
    corners: [{ frame: overlap }], pixels: 1, delta: 1, onlyAt1x: true,
  });
  await page.mouse.up({ button: "middle" });
  expect(reuse.copies).toBeGreaterThan(warm.copies);
  expect(reuse.paints).toBe(warm.paints);

  const wheel = async (delta: number) => {
    const previous = await camera(page);
    // Chromium can scale CDP wheel deltas on a Retina viewport. Observe the actual
    // trusted event and verify the corresponding world coordinate before reading pixels.
    const [dx] = await Promise.all([
      page.evaluate(() => new Promise<number>(resolve => {
        document.addEventListener("wheel", event => resolve(event.deltaX), { once: true, capture: true });
      })),
      page.mouse.wheel(delta, 0),
    ]);
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(previous.x + dx / previous.zoom, 6);
    await nextPaint(page);
    return dx;
  };
  await wheel(8);
  await wheel(8);
  const integer = await counts();
  const fraction = await wheel(0.5);
  const deviceShift = fraction * await page.evaluate(() => devicePixelRatio);
  if (Math.abs(deviceShift - Math.round(deviceShift)) < 1e-6) {
    test.info().annotations.push({ type: "wheel", description: `Chromium delivered ${deviceShift} whole device pixels` });
    return;
  }
  const partial = await counts();
  expect(partial.paints).toBeGreaterThan(integer.paints);
  await wheel(-0.5);
  const realigned = await counts();
  expect(realigned.copies).toBeGreaterThan(partial.copies);
  expect(realigned.paints).toBe(partial.paints);
  await wheel(0.5);
  await compareWithFullPaint(page, "fractional device-pixel wheel pan");
  console.log("trusted fractional wheel", { deviceShift, realignedCopies: realigned.copies - partial.copies });
}

test("dense camera pans match full board paints at the edges, after an edit and across zoom", async ({ page }) => {
  await checkDensePan(page);
});
test.describe("Retina canvas", () => {
  test.use({ deviceScaleFactor: 2 });
  test("dense camera pans match full board paints on a 2× backing store", async ({ page }) => {
    await checkDensePan(page);
  });
});
