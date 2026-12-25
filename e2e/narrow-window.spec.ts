import { expect, test } from "@playwright/test";
import { openBoard, register, seedNote } from "./helpers";
import { surfaceViolations } from "./invariants";
import { board, screenOf } from "./touch-helpers";

/**
 * The same layers under a mouse (ADR-366): a window of 800 px takes the narrow layout, a wide
 * one keeps its own, and in both the header menus open over the properties.
 */
for (const screen of [{ width: 800, height: 700 }, { width: 1440, height: 900 }]) {
  test(`a mouse finds the object, undo and the header menus beside the properties at ${screen.width} px`, async ({ page }) => {
    await page.setViewportSize(screen);
    const account = await register(page, "narrow-window");
    const id = await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Идея");
    const other = await seedNote(page, account.boardId, { x: 200, y: 0 }, undefined, "Другая");
    await openBoard(page, account.slug, { lang: "ru", template: "empty" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
    const made = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
      data: { objectIds: [id, other], votesPerSubject: 3, minutes: 10, anonymous: true },
    });
    expect(made.status(), await made.text()).toBe(201);
    await expect(page.locator(".vote-board-bar")).toBeVisible();
    await expect(page.locator(".workspace[data-edges]")).toHaveCount(screen.width <= 900 ? 1 : 0);
    await page.waitForTimeout(350);
    const point = await screenOf(page, id);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.waitForTimeout(350);
    for (const button of await page.locator(".canvas-hud button:enabled, .vote-board-bar").all()) await button.click({ trial: true });

    await page.keyboard.press("Alt+Enter");
    const panel = page.locator("aside.inspector");
    await expect(panel).toBeVisible();
    await page.waitForTimeout(350);
    const at = await screenOf(page, id);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, at)).toContain("layer");
    await page.locator(".tool-rail").getByRole("button", { name: "Выбор", exact: true }).click({ trial: true });
    const undo = page.locator(".tool-history-button").first();
    await panel.locator(".inspector-body button").nth(3).click();
    await undo.click();
    await expect(undo).toBeDisabled();
    if (screen.width <= 900) expect(await surfaceViolations(page, "properties", "aside.inspector")).toEqual([]);

    // By keyboard: the menu opens over the panel, Escape closes it and returns the focus.
    const trigger = page.locator(".account-button");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator(".topbar .rm-popover, .topbar .rm-menu").first();
    await expect(menu).toBeVisible();
    await page.waitForTimeout(250);
    expect(await menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [0.1, 0.5, 0.9].filter((part) => !element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * part))).length;
    }), "the menu lies over the panel").toBe(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(panel).toBeVisible();
  });
}
