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
  await openBoard(page, account.boardId, { template: "empty", lang: "ru" });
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

  await page.getByRole("button", { name: "Создать комнату из версии" }).click();
  const create = page.getByRole("dialog", { name: "Создать комнату из версии" });
  await create.getByLabel("Название комнаты").fill("Версии — эксперимент");
  await create.getByRole("button", { name: "Создать комнату" }).click();

  await expect(page.locator(".board-title-sub")).toContainText("из версии «Согласовали MVP»");
  await expect(page.locator(".board-title-button")).toContainText("Версии — эксперимент");
});
