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
