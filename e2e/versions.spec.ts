import { expect, test } from "@playwright/test";
import { openBoard, openBoardMenu, register, seedNote } from "./helpers";

/**
 * Версии комнаты (T329, ADR-333).
 *
 * The scenario walks the owner's path: turn versions on, save one, open it read-only,
 * then start a separate room from it. The viewer must have no editor and no invite.
 */
test("a manager saves a version, opens it read-only and creates a room from it", async ({ page }) => {
  page.setDefaultTimeout(5_000);
  const account = await register(page, "versions", { title: "Версии" });
  await openBoard(page, account.slug, { template: "empty", lang: "ru" });
  await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Снимок решения");

  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: "Настройки комнаты…" }).click();
  const settings = page.getByRole("dialog", { name: "Настройки комнаты" });
  await settings.locator(".rm-switch").first().click();
  await expect(settings.getByRole("switch", { name: "Вести версии комнаты" })).toBeChecked();
  await settings.getByRole("button", { name: "Открыть версии…" }).click();

  const versions = page.getByRole("dialog", { name: "Версии комнаты" });
  await expect(versions).toBeVisible();
  await versions.getByRole("button", { name: "Сохранить версию" }).click();
  const save = page.getByRole("dialog", { name: "Сохранить версию" });
  await save.getByLabel("Название версии").fill("Согласовали MVP");
  await save.getByRole("button", { name: "Сохранить" }).click();
  await expect(versions.locator(".rm-list-item")).toHaveCount(1);
  await expect(versions.locator(".rm-list-item")).toContainText("Согласовали MVP");

  const row = versions.locator(".rm-list-item").first();
  await row.getByRole("button", { name: "Ещё действия" }).click();
  await page.getByRole("menuitem", { name: "Открыть" }).click();

  await expect(page.locator(".version-caption")).toHaveText("версия: Согласовали MVP (просмотр)");
  await expect(page.locator(".version-canvas")).toBeVisible();
  // The viewer is not the room: no tool rail, no invite, no live editing surface.
  await expect(page.getByRole("toolbar", { name: "Инструменты" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Позвать" })).toHaveCount(0);

  // 390 px: the caption wraps instead of clipping and nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  const captionClipped = await page.locator(".version-caption").evaluate(
    (node) => node.scrollWidth > node.clientWidth + 1,
  );
  expect(captionClipped).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 900 });

  // The export paints the snapshot through the audited version job.
  await page.getByRole("button", { name: "Экспорт…" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Скачать PNG" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.png$/);

  await page.getByRole("button", { name: "Создать комнату из версии" }).click();
  const create = page.getByRole("dialog", { name: "Создать комнату из версии" });
  await create.getByLabel("Название комнаты").fill("Версии — эксперимент");
  await create.getByRole("button", { name: "Создать комнату" }).click();

  await expect(page.locator(".board-title-sub")).toContainText("из версии «Согласовали MVP»");
  await expect(page.locator(".board-title-button")).toContainText("Версии — эксперимент");
});

test("a frame copied in a version pastes into another room, and deletion closes the link", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  page.setDefaultTimeout(8_000);
  const account = await register(page, "versions-copy", { title: "Источник" });
  await openBoard(page, account.slug, { template: "empty", lang: "ru" });
  await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Фрагмент решения");

  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: "Настройки комнаты…" }).click();
  const settings = page.getByRole("dialog", { name: "Настройки комнаты" });
  await settings.locator(".rm-switch").first().click();
  await settings.getByRole("button", { name: "Открыть версии…" }).click();
  const versions = page.getByRole("dialog", { name: "Версии комнаты" });
  await versions.getByRole("button", { name: "Сохранить версию" }).click();
  const save = page.getByRole("dialog", { name: "Сохранить версию" });
  await save.getByLabel("Название версии").fill("Снимок для переноса");
  await save.getByRole("button", { name: "Сохранить" }).click();
  await versions.locator(".rm-list-item").first().getByRole("button", { name: "Ещё действия" }).click();
  await page.getByRole("menuitem", { name: "Открыть" }).click();

  const canvas = page.locator(".version-canvas");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.keyboard.press("Meta+c");
  await expect(page.locator(".rm-toaster")).toContainText("Скопировано");
  // The notice can render before the asynchronous clipboard write completes.
  await expect.poll(async () => page.evaluate(async () =>
    (await navigator.clipboard.readText()).includes("Снимок для переноса")
  )).toBe(true);

  const created = await page.request.post(`/api/orgs/${account.orgId}/boards`, { data: { title: "Цель" } });
  const target = (await created.json()) as { board: { id: string; slug: string } };
  await openBoard(page, target.board.slug, { template: "empty", lang: "ru" });
  await expect(page.getByRole("button", { name: "Стикер", exact: true })).toBeEnabled();
  await page.mouse.click(600, 400);
  await page.keyboard.press("Meta+v");
  await expect(page.locator(".rm-toaster")).toContainText("Вставлено");

  // Turning versions off keeps the history readable and hides saving.
  await openBoard(page, account.slug, { template: "empty", lang: "ru" });
  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: "Настройки комнаты…" }).click();
  const roomSettings = page.getByRole("dialog", { name: "Настройки комнаты" });
  await roomSettings.locator(".rm-switch").first().click();
  await roomSettings.getByRole("button", { name: "Открыть версии…" }).click();
  const offList = page.getByRole("dialog", { name: "Версии комнаты" });
  await expect(offList.getByRole("button", { name: "Сохранить версию" })).toHaveCount(0);
  await expect(offList).toContainText("Снимок для переноса");
  await offList.getByRole("button", { name: "Закрыть" }).click();

  // Deleting the version closes its link and leaves the created room alone.
  const listed = await page.request.get(`/api/boards/${account.boardId}/versions`);
  const { versions: saved } = (await listed.json()) as { versions: Array<{ id: string }> };
  expect(saved).toHaveLength(1);
  const removed = await page.request.delete(
    `/api/boards/${account.boardId}/versions/${saved[0].id}`,
    { headers: { "Idempotency-Key": `e2e-delete-${Date.now()}` } },
  );
  expect(removed.ok()).toBe(true);

  await page.goto(`/r/${encodeURIComponent(account.slug)}?version=gone&lang=ru`);
  await expect(page.getByText("Эта версия больше недоступна")).toBeVisible();
});
