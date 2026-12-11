import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

/**
 * A frame budget, measured on the same harness the painters use (roadmap Q2.3).
 *
 * 60 notes and 120 connectors, one note moving every frame. The canvas is deliberately
 * smaller than the manual 1440×900 target; this gate catches a painter regression, not
 * the absolute speed of a laptop.
 */
test("120 connectors stay inside the frame budget", async ({ page }) => {
  await page.goto("/__ds?view=perf&lang=en");
  await page.waitForFunction(
    () => Boolean((window as unknown as Record<string, unknown>).__connectorPerf),
    undefined,
    { timeout: 30_000 },
  );
  const measured = (await page.evaluate(
    () => (window as unknown as Record<string, unknown>).__connectorPerf,
  )) as { fps: number; average: number; worst: number };

  console.log("connector perf", measured);
  // `fps` is reported for context, not asserted: a shared CI runner can throttle
  // requestAnimationFrame independently of paint time (42.8 fps with a 5.7 ms average
  // was observed on GitHub). The frame budget is the signal that catches a painter
  // regression, so assert that and leave the scheduler to the runner.
  expect(measured.average).toBeLessThan(16);
  expect(measured.worst).toBeLessThan(80);
});

/**
 * A drag paints once per frame, not once per pointer event (ADR-213 step 1).
 *
 * The preview is coalesced through `requestAnimationFrame`; without it a 120 Hz pointer
 * asks for 120 board repaints a second. The assertion is a ceiling, not a benchmark: one
 * paint per frame at 70 Hz plus a small margin for the first and last frames.
 */
test("a drag costs one paint per frame, not one per pointer event", async ({ page }) => {
  const { freshBoard, addSticky } = await import("./helpers");
  await freshBoard(page, "perf-drag");
  await addSticky(page);

  const view = await page.evaluate(() => {
    const probe = (window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ type: string; x: number; y: number }>;
      };
    }).__remo;
    const note = probe.widgets.find((widget) => widget.type === "sticky_note");
    if (!note) throw new Error("no sticky note");
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      camera: probe.camera,
      note: { x: note.x, y: note.y },
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  });

  const centre = {
    x: view.rect.left + view.rect.width / 2 + (view.note.x - view.camera.x) * view.camera.zoom,
    y: view.rect.top + view.rect.height / 2 + (view.note.y - view.camera.y) * view.camera.zoom,
  };

  const stats = () =>
    page.evaluate(() => {
      const probe = (window as unknown as {
        __remo: { paintStats: { board: number } };
      }).__remo;
      return { paints: probe.paintStats.board, time: performance.now() };
    });

  const before = await stats();
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 260, centre.y + 180, { steps: 120 });
  await page.mouse.up();
  const after = await stats();

  const moves = 120;
  const paints = after.paints - before.paints;
  const elapsedMs = after.time - before.time;
  const ceiling = Math.ceil((elapsedMs / 1000) * 70) + 3;
  console.log("drag paints", { moves, paints, elapsedMs: Math.round(elapsedMs), ceiling });
  // One paint per frame at the pointer's pace.
  expect(paints).toBeLessThanOrEqual(ceiling);

  // Now a burst: 120 moves inside one task, far faster than a frame. The coalescer must
  // turn them into a couple of paints, not 120.
  const burst = await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const probe = (window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ type: string; x: number; y: number }>;
        paintStats: { board: number };
      };
    }).__remo;
    const note = probe.widgets.find((widget) => widget.type === "sticky_note");
    if (!note) throw new Error("no sticky note");
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + rect.width / 2 + (note.x - probe.camera.x) * probe.camera.zoom;
    const y = rect.top + rect.height / 2 + (note.y - probe.camera.y) * probe.camera.zoom;
    const before = probe.paintStats.board;
    Element.prototype.setPointerCapture = function () {};
    Element.prototype.releasePointerCapture = function () {};
    const fire = (type: string, atX: number, atY: number, buttons: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: atX,
          clientY: atY,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          buttons,
        }),
      );
    fire("pointerdown", x, y, 1);
    for (let index = 1; index <= 120; index += 1) {
      fire("pointermove", x + index, y + index / 2, 1);
    }
    fire("pointerup", x + 120, y + 60, 0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { paints: probe.paintStats.board - before, moves: 120 };
  });
  console.log("burst paints", burst);
  expect(burst.paints).toBeLessThan(10);
});

test("four fitted presentation frames keep their drag shadows within a screen-space budget", async ({ page }) => {
  const { openBoard, register, seedObject, settleCamera, waitForBoardEditor } = await import("./helpers");
  const { boardId, slug } = await register(page, "perf-fit-frames");
  const frames = [];
  for (const y of [-1250, 1250]) {
    for (const x of [-1750, 1750]) {
      const id = await seedObject(page, boardId, {
        type: "frame", x, y, width: 1920, height: 1080, title: "Presentation frame",
      });
      await seedObject(page, boardId, { type: "shape", parentId: id, x, y, width: 100, height: 80 });
      frames.push({ id, x, y });
    }
  }
  await openBoard(page, slug);
  await waitForBoardEditor(page);
  await settleCamera(page);
  type Probe = { camera: { x: number; y: number; zoom: number }; selectedIds: string[];
    widgets: Array<{ id: string; x: number }> };
  const labels = await page.evaluate((frames) => {
    const { camera } = (window as unknown as { __remo: Probe }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return { zoom: camera.zoom, points: frames.map(({ x, y }) => ({
      x: rect.left + rect.width / 2 + (x - 960 + 15 - camera.x) * camera.zoom,
      y: rect.top + rect.height / 2 + (y - 540 - 8 - camera.y) * camera.zoom,
    })) };
  }, frames);
  expect(labels.zoom).toBeGreaterThan(0.15);
  expect(labels.zoom).toBeLessThan(0.3);
  for (const [i, point] of labels.points.entries()) {
    if (i === 1) await page.keyboard.down("Shift");
    await page.mouse.click(point.x, point.y);
  }
  await page.keyboard.up("Shift");
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __remo: Probe }).__remo.selectedIds,
  )).toEqual(frames.map(({ id }) => id));

  // Canvas shadows use backing-store pixels. Observe only this board's context,
  // pass every assignment through, and express the maximum in CSS pixels.
  const board = page.locator("canvas.layer.board");
  await board.evaluate((element: HTMLCanvasElement) => {
    const ctx = element.getContext("2d")!;
    const native = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "shadowBlur")!;
    const density = element.width / element.getBoundingClientRect().width;
    let maximum = 0;
    Object.defineProperty(ctx, "shadowBlur", {
      get: () => native.get!.call(ctx),
      set: (value: number) => {
        native.set!.call(ctx, value);
        maximum = Math.max(maximum, value / density);
        element.dataset.maxDragBlur = String(maximum);
      },
    });
  });
  const point = labels.points[3]!;
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 42, point.y + 13, { steps: 4 });
  await expect.poll(async () => Number(await board.getAttribute("data-max-drag-blur"))).toBeGreaterThan(0);
  expect(Number(await board.getAttribute("data-max-drag-blur"))).toBeLessThanOrEqual(18.1);
  await page.mouse.up();
  await expect.poll(() => page.evaluate((frames) => {
    const { widgets } = (window as unknown as { __remo: Probe }).__remo;
    return frames.every(({ id, x }) => widgets.some(w => w.id === id && w.x > x + 100));
  }, frames)).toBe(true);
});

test("a loaded font and a remote edit refresh the painted label in an open room", async ({ page, browser }) => {
  const { openBoard, register, seedObject } = await import("./helpers");
  const { boardId, slug } = await register(page, "label-font");
  const before = "WiiiiWiiWiii";
  const after = "WideWednesday";
  const shapeId = await seedObject(page, boardId, {
    type: "shape", x: 0, y: 0, width: 400, height: 100, content: before,
    style: { fontSize: 24, textAlign: "center" },
  });
  await page.route("**/late-label.woff2", route => route.fulfill({
    contentType: "font/woff2",
    path: resolve(__dirname, "../packages/ui/src/fonts/inter-latin-wght-normal.woff2"),
  }));
  await page.addInitScript(({ before, after }) => {
    localStorage.setItem("remo.settings", JSON.stringify({ text: { fontFamily: '"Late Label", monospace' } }));
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
      if (this.canvas.classList.contains("board") && (text === before || text === after)) {
        this.canvas.dataset.drawnLabel = JSON.stringify({ text, x, font: this.font });
      }
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
    };
  }, { before, after });
  await openBoard(page, slug);
  const board = page.locator("canvas.layer.board");
  const label = async () => {
    const value = await board.getAttribute("data-drawn-label");
    return value ? JSON.parse(value) as { text: string; x: number; font: string } : null;
  };
  const actualWidth = (text: string, font: string) => page.evaluate(({ text, font }) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = font;
    return ctx.measureText(text).width;
  }, { text, font });
  await expect.poll(async () => (await label())?.text).toBe(before);
  const fallback = (await label())!;
  expect(fallback.font).toContain("Late Label");
  const oldWidth = await actualWidth(before, fallback.font);
  expect(fallback.x).toBeCloseTo(-oldWidth / 2, 1);

  // The family name in the room settings stays identical. Its metrics change only when
  // a real face finishes loading, and that event must repaint the untouched room.
  await page.evaluate(async () => {
    document.fonts.add(new FontFace("Late Label", "url(/late-label.woff2)"));
    await document.fonts.load('24px "Late Label"');
    await document.fonts.ready;
  });
  const newWidth = await actualWidth(before, fallback.font);
  expect(Math.abs(newWidth - oldWidth)).toBeGreaterThan(1);
  await expect.poll(async () => (await label())?.x).toBeCloseTo(-newWidth / 2, 1);

  const writer = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    storageState: await page.context().storageState(),
  });
  try {
    const changed = await writer.request.post(`/api/boards/${boardId}/commands`, {
      headers: { "Idempotency-Key": "remote-label-edit" },
      data: { command: "board.item.update", input: { id: shapeId, patch: { content: after } } },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await expect.poll(async () => (await label())?.text).toBe(after);
    const expectedWidth = await actualWidth(after, fallback.font);
    expect((await label())!.x).toBeCloseTo(-expectedWidth / 2, 1);
  } finally {
    await writer.close();
  }
});
