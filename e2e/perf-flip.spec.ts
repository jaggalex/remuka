import { expect, test } from "@playwright/test";
import { freshBoard, seedObject, waitForBoardEditor } from "./helpers";

/**
 * The answers turn on a crowded section (ADR-320 §4, stage Р3).
 *
 * The design allows an instant change for an overloaded frame; this measurement states
 * what "overloaded" actually costs. It seeds 1000 two-sided notes in one section, fits
 * them on screen and samples the board paint time while the answers turn, then repeats
 * the change with reduced motion (an instant swap). It asserts a budget, not a laptop's
 * speed: the number is printed so a regression is visible before the threshold is.
 */
test("1000 two-sided notes keep the frame budget while the answers turn", async ({ page }) => {
  test.setTimeout(300_000);
  const account = await freshBoard(page, "perf-flip", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 4200,
    height: 3200,
    title: "Turn",
  });
  const notes = 1000;
  const columns = 40;
  for (let index = 0; index < notes; index += 1) {
    await seedObject(page, account.boardId, {
      type: "sticky_note",
      x: -1755 + (index % columns) * 90,
      y: -1080 + Math.floor(index / columns) * 90,
      width: 80,
      height: 80,
      parentId: frameId,
      content: "Q",
      back: "A",
    });
  }
  await page.reload();
  await waitForBoardEditor(page);
  await page.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(1500);

  // The frame is a canvas object: click an empty part of its body, above the notes.
  const point = await page.evaluate(() => {
    const probe = (window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ type: string; x: number; y: number; width: number; height: number }>;
      };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    const frame = probe.widgets.find((widget) => widget.type === "frame");
    if (!frame) throw new Error("no section");
    const world = {
      x: frame.x - frame.width / 2 + 100,
      y: frame.y - frame.height / 2 + 100,
    };
    return {
      x: rect.left + rect.width / 2 + (world.x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (world.y - probe.camera.y) * probe.camera.zoom,
    };
  });
  await page.mouse.click(point.x, point.y);

  /**
   * Sampling starts before the click and runs in the page.
   *
   * The turn lasts 220 ms, and one paint on a 1000-note board already costs tens of
   * milliseconds; a Playwright round-trip between the click and the first sample would
   * miss most of it. The sampler is armed first, the real bar button is clicked, and the
   * rows are read once the window closes.
   */
  const begin = (ms: number) =>
    page.evaluate((windowMs) => {
      const rows: Array<{ t: number; ms: number; flips: number }> = [];
      const state = window as unknown as {
        __flipSamples: typeof rows;
        __flipSamplesDone: boolean;
      };
      state.__flipSamples = rows;
      state.__flipSamplesDone = false;
      const at = performance.now();
      let lastFlip = 0;
      const tick = () => {
        const now = performance.now();
        const perf = (window as unknown as {
          __remo: { perf: () => { lastBoardMs: number; flips?: unknown[] } };
        }).__remo.perf();
        const flips = perf.flips?.length ?? 0;
        rows.push({ t: now - at, ms: perf.lastBoardMs, flips });
        if (flips > 0) lastFlip = now;
        // Stop once the turn has been quiet for a while, or at the window edge.
        if (now - at < windowMs && !(lastFlip && now - lastFlip > 300)) {
          requestAnimationFrame(tick);
        } else {
          state.__flipSamplesDone = true;
        }
      };
      requestAnimationFrame(tick);
    }, ms);
  const read = () =>
    page.evaluate(
      () => (window as unknown as { __flipSamples: Array<{ t: number; ms: number; flips: number }> })
        .__flipSamples,
    );

  const bar = page.locator(".section-answers-bar");
  await expect(bar).toBeVisible();
  await begin(4000);
  await bar
    .getByRole("button", { name: /Show answers to everyone|Показать ответы всем/ })
    .click();
  await page.waitForFunction(
    () => (window as unknown as { __flipSamplesDone?: boolean }).__flipSamplesDone,
    undefined,
    { timeout: 10_000 },
  );
  const turning = await read();
  const effect = turning.filter((row) => row.flips > 0);
  expect(effect.length).toBeGreaterThan(2);

  // The same change with reduced motion: one board paint, no turn.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await begin(900);
  await bar
    .getByRole("button", { name: /Hide answers from everyone|Скрыть ответы для всех/ })
    .click();
  await page.waitForFunction(
    () => (window as unknown as { __flipSamplesDone?: boolean }).__flipSamplesDone,
    undefined,
    { timeout: 10_000 },
  );
  const instant = await read();

  const average = (rows: Array<{ ms: number }>) =>
    rows.reduce((sum, row) => sum + row.ms, 0) / Math.max(1, rows.length);
  const worst = (rows: Array<{ ms: number }>) => Math.max(0, ...rows.map((row) => row.ms));
  const measured = {
    notes,
    turning: { frames: effect.length, average: average(effect), worst: worst(effect) },
    // The instant run repeats its one paint across idle frames, so only the worst frame
    // is a meaningful number there; the turn's frames are each a real paint.
    instant: { frames: instant.length, worst: worst(instant) },
  };
  console.log("flip perf", measured);

  // 1000 visible notes in a shared runner are heavy whatever the effect does; the turn
  // must not multiply that cost (one sheet scale and a text alpha per note).
  expect(measured.turning.average).toBeLessThan(80);
  expect(measured.turning.worst).toBeLessThan(300);
  expect(measured.turning.average).toBeLessThan(measured.instant.worst * 4 + 20);
});
