import { expect, test, type Page } from "@playwright/test";
import { freshBoard, seedObject, waitForBoardEditor } from "./helpers";

/**
 * Two-sided sticky notes: the facilitator's command, the back editor and the narrow
 * screen sheet (ADR-320, stages Д1/Д2 and Р2).
 *
 * The canvas has no DOM text, so the scenario reads the materialised side and the back
 * text from the development probe and the result from the section bar.
 */

function worldToClient(page: Page, point: { x: number; y: number }) {
  return page.evaluate((world) => {
    const probe = window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    };
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (world.x - probe.__remo.camera.x) * probe.__remo.camera.zoom,
      y: rect.top + rect.height / 2 + (world.y - probe.__remo.camera.y) * probe.__remo.camera.zoom,
    };
  }, point);
}

async function seedSection(page: Page, boardId: string) {
  const frameId = await seedObject(page, boardId, {
    type: "frame",
    x: 400,
    y: 300,
    width: 640,
    height: 360,
    title: "Разбор решений",
  });
  const noteId = await seedObject(page, boardId, {
    type: "sticky_note",
    x: 400,
    y: 300,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Вопрос",
    back: "Ответ",
  });
  return { frameId, noteId };
}

async function fit(page: Page) {
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);
}

async function selectSection(page: Page) {
  const point = await worldToClient(page, { x: 100, y: 140 });
  await page.mouse.click(point.x, point.y);
}

test("a facilitator shows and hides a section's answers and edits the back", async ({
  page,
}) => {
  const account = await freshBoard(page, "flip-host", { template: "empty" });
  const { noteId } = await seedSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await fit(page);
  await selectSection(page);

  const bar = page.locator(".section-answers-bar");
  await expect(bar).toBeVisible();
  await bar
    .getByRole("button", { name: /Show answers to everyone|Показать ответы всем/ })
    .click();
  await expect(bar.locator(".section-answers-chip")).toContainText(
    /Answers are visible|Ответы показаны/,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        noteId,
      ),
    )
    .toBe("back");
  await expect(page.locator(".section-title-strip .section-answers-chip")).toContainText(
    /Answers are visible|Ответы показаны/,
  );

  await bar
    .getByRole("button", { name: /Hide answers from everyone|Скрыть ответы для всех/ })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        noteId,
      ),
    )
    .toBe("front");

  const note = await worldToClient(page, { x: 400, y: 300 });
  await page.mouse.click(note.x, note.y);
  const noteBar = page.locator(".note-selection-bar");
  await expect(noteBar).toBeVisible();
  await noteBar
    .getByRole("button", { name: /Edit back side|Редактировать оборот/ })
    .click();
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; backText?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.backText ?? "",
        noteId,
      ),
    )
    .toContain("Ответ!");
});

test("the answers can be hidden before the server has answered the request that showed them", async ({ page }) => {
  const account = await freshBoard(page, "flip-early", { template: "empty" });
  await seedSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await fit(page);
  await selectSection(page);
  // The room hears of the change over its socket, and the reply to the request can be later.
  let late = true;
  await page.route("**/commands", async (route) => {
    const response = await route.fetch();
    if (late) {
      late = false;
      await new Promise((done) => setTimeout(done, 3000));
    }
    await route.fulfill({ response });
  });
  const bar = page.locator(".section-answers-bar");
  const chip = bar.locator(".section-answers-chip");
  await bar.getByRole("button", { name: /Show answers to everyone/ }).click();
  await expect(chip).toBeVisible();
  await bar.getByRole("button", { name: /Hide answers from everyone/ }).click();
  await expect(chip).toHaveCount(0, { timeout: 2000 });
  // The late reply changes nothing.
  await page.waitForTimeout(2500);
  await expect(chip).toHaveCount(0);
  await expect(bar.getByRole("button", { name: /Show answers to everyone/ })).not.toHaveAttribute("aria-busy", "true");
});

test("the section and sticker commands are bottom sheets at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const account = await freshBoard(page, "flip-mobile", { template: "empty" });
  const { noteId } = await seedSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await fit(page);
  await selectSection(page);

  const sheet = page.locator(".section-answers-sheet");
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("button", { name: /Show answers to everyone|Показать ответы всем/ })
    .click();
  await expect(sheet.locator(".section-answers-chip")).toContainText(
    /Answers are visible|Ответы показаны/,
  );

  const note = await worldToClient(page, { x: 400, y: 300 });
  await page.mouse.click(note.x, note.y);
  const sticker = page.locator(".sticker-sheet");
  await expect(sticker).toBeVisible();
  await expect(sticker.locator(".sticker-sheet-back")).toContainText(/Section|Раздел/);
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        noteId,
      ),
    )
    .toBe("back");
});

/** Sample the probe while the note turns; the painter writes one row per painted frame. */
async function sampleFlip(page: Page, id: string, ms = 420) {
  return page.evaluate(
    async ({ id: noteId, ms: windowMs }) => {
      const at = performance.now();
      const rows: Array<{
        t: number;
        ageMs: number;
        side: string;
        scale: number;
        textAlpha: number;
      }> = [];
      await new Promise<void>((resolve) => {
        const tick = () => {
          const now = performance.now();
          const probe = (window as unknown as {
            __remo: {
              perf: () => {
                flips?: Array<{
                  id: string;
                  ageMs: number;
                  side: string;
                  scale: number;
                  textAlpha: number;
                }>;
              };
            };
          }).__remo;
          const flip = probe.perf().flips?.find((entry) => entry.id === noteId);
          if (flip) rows.push({ t: now - at, ...flip });
          if (now - at < windowMs) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      return rows;
    },
    { id, ms },
  );
}

test("a section's answers turn over in 220 ms and swap the text at the narrow phase", async ({
  page,
}) => {
  const account = await freshBoard(page, "flip-motion", { template: "empty" });
  const { noteId } = await seedSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await fit(page);
  await selectSection(page);

  const bar = page.locator(".section-answers-bar");
  await expect(bar).toBeVisible();
  await bar
    .getByRole("button", { name: /Show answers to everyone|Показать ответы всем/ })
    .click();

  const samples = await sampleFlip(page, noteId);
  expect(samples.length).toBeGreaterThan(2);

  // The old side holds until the sheet is edge-on, then the answer appears.
  const swap = samples.findIndex(
    (sample, index) => index > 0 && sample.side === "back" && samples[index - 1]!.side === "front",
  );
  expect(swap).toBeGreaterThan(0);
  expect(samples[swap]!.ageMs).toBeGreaterThan(70);
  expect(samples[swap]!.ageMs).toBeLessThan(130);
  // The first frame on the new side is the one after the edge; a 60 Hz sample can land a
  // few milliseconds into the opening, so this is a near-edge bound, not the 0.06 itself.
  expect(samples[swap]!.scale).toBeLessThan(0.35);
  expect(Math.min(...samples.map((sample) => sample.scale))).toBeLessThan(0.25);

  // Text is gone through the narrow phase and the turn is over by the design's 220 ms.
  for (const sample of samples) {
    if (sample.ageMs > 70 && sample.ageMs < 150) expect(sample.textAlpha).toBeLessThan(0.05);
  }
  expect(Math.max(...samples.map((sample) => sample.ageMs))).toBeLessThan(250);
  expect(Math.max(...samples.map((sample) => sample.ageMs))).toBeGreaterThan(150);

  // The confirmed side is the answer, and no turn is left behind.
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        noteId,
      ),
    )
    .toBe("back");
  const flips = await page.evaluate(
    () =>
      (window as unknown as { __remo: { perf: () => { flips?: unknown[] } } }).__remo.perf()
        .flips ?? [],
  );
  expect(flips).toEqual([]);
});

test("reduced motion shows the confirmed side without the turn", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const account = await freshBoard(page, "flip-calm", { template: "empty" });
  const { noteId } = await seedSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await fit(page);
  await selectSection(page);

  await page
    .locator(".section-answers-bar")
    .getByRole("button", { name: /Show answers to everyone|Показать ответы всем/ })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        noteId,
      ),
    )
    .toBe("back");
  const flips = await page.evaluate(
    () =>
      (window as unknown as { __remo: { perf: () => { flips?: unknown[] } } }).__remo.perf()
        .flips ?? [],
  );
  expect(flips).toEqual([]);
});
