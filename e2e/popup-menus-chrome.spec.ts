import { expect, test } from "@playwright/test";
import { ensureProperties, freshBoard, openBoard, register } from "./helpers";
import { boardWithNote, centreOf, probe, unreachableRows, type Probe } from "./popup-helpers";

/** Menus of the header, the panels and the section badge (ADR-359, audit package PKG-02). */

test("a header menu closes on a press past it, and the board keeps the keyboard (UX-123)", async ({ page }) => {
  const id = await boardWithNote(page, "header-menus");
  const openers = [
    page.getByRole("button", { name: /^Меню комнаты:/ }),
    page.getByRole("button", { name: "Провести", exact: true }),
    page.getByRole("button", { name: /^Аккаунт и интерфейс/ }),
    page.locator(".people-trigger"),
  ];
  const agent = page.getByRole("button", { name: "Агент", exact: true });
  if (await agent.count()) openers.push(agent);
  for (const opener of openers) {
    for (const [x, y] of [[1000, 700], [700, 150], [1250, 500]] as const) {
      await opener.click();
      await expect(opener).toHaveAttribute("aria-expanded", "true");
      // The account menu is tall enough to hold one of the points.
      const own = await page.evaluate(([px, py]) =>
        Boolean(document.elementFromPoint(px!, py!)?.closest(".rm-menu, .rm-popover")), [x, y]);
      if (own) {
        await opener.click();
        continue;
      }
      await page.mouse.click(x, y);
      await expect(opener).toHaveAttribute("aria-expanded", "false");
    }
    // The trigger still toggles: one press opens, the next closes.
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "true");
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "false");
  }

  // One press goes from one header menu to another.
  await openers[0]!.click();
  await openers[1]!.click();
  await expect(openers[0]!).toHaveAttribute("aria-expanded", "false");
  await expect(openers[1]!).toHaveAttribute("aria-expanded", "true");

  // The press that closed the menu also reached the note; the keyboard follows it.
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await probe(page)).selectedIds).toEqual([id]);
  // Not on the trigger, where the next Space would open the menu again.
  await expect(page.locator(".layer.overlay")).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toBeVisible();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }]) {
  test(`every row of «More actions» in the panel is reachable at ${viewport.width} (UX-073)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await freshBoard(page, "more-actions", { template: "kanban-framework" });
    await ensureProperties(page);
    await page.waitForTimeout(400);
    const point = await page.evaluate(() => {
      const state = (window as unknown as { __remo: Probe & {
        layouts: { placements: { x: number; y: number }[] }[] } }).__remo;
      const card = state.layouts[0]!.placements[0]!;
      const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2 + (card.x - state.camera.x) * state.camera.zoom,
        y: rect.top + rect.height / 2 + (card.y - state.camera.y) * state.camera.zoom,
      };
    });
    await page.mouse.click(point.x, point.y);
    const more = page.locator("aside.inspector").getByRole("button", { name: "More actions", exact: true });
    for (const summary of await page.locator("aside.inspector summary").all()) {
      if (await more.isVisible()) break;
      await summary.click();
    }
    await more.scrollIntoViewIfNeeded();
    await more.click();
    const list = page.getByRole("menu", { name: "More actions", exact: true });
    await expect(list).toBeVisible();
    await expect(list.getByRole("menuitem").first()).toBeFocused();
    expect(await unreachableRows(page, ".rm-menu")).toEqual([]);

    // Escape closes the menu alone and gives focus back to the button.
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(more).toBeFocused();
    expect((await probe(page)).selectedIds).toHaveLength(1);
    // Tab leaves from the button, not from the end of the page where the menu is drawn.
    await more.click();
    await expect(list.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(list).toHaveCount(0);
    await expect(page.locator("aside.inspector :focus")).toHaveCount(1);
    await expect(more).not.toBeFocused();
    await more.click();
    await list.getByRole("menuitem", { name: "Clear selection", exact: true }).click();
    await expect.poll(async () => (await probe(page)).selectedIds).toEqual([]);
  });
}

test("the section view menu closes on a press past it, Escape and a scroll (UX-152)", async ({ page }) => {
  const account = await register(page, "view-menu");
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  await page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Таблица", exact: true }).click();
  await page.mouse.click(700, 450);
  const badge = page.locator(".section-view-badge");
  await expect(badge).toBeVisible();
  const list = page.locator('.rm-menu[role="menu"]');
  const open = async () => {
    await badge.click();
    await expect(list).toBeVisible();
    await expect(badge).toHaveAttribute("aria-expanded", "true");
  };
  await open();
  await page.mouse.click(1250, 820);
  await expect(list).toHaveCount(0);
  await open();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await open();
  await page.mouse.move(1250, 820);
  await page.mouse.wheel(0, 60);
  await expect(list).toHaveCount(0);
  await open();
  await list.getByRole("menuitemcheckbox", { name: "Раздел", exact: true }).click();
  await expect(list).toHaveCount(0);
  await expect(badge).toHaveCount(0);
});

test("the comments panel keeps its close button inside (UX-137)", async ({ page }) => {
  for (const lang of ["ru", "en"] as const) {
    const account = await register(page, `comments-${lang}`);
    await openBoard(page, account.slug, { lang });
    for (const width of [1440, 820, 390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator(".board-title-button").click();
      await page.locator('[data-command="room.more"]').click();
      await page.locator('[data-command="header.comments"]').click();
      const panel = page.locator(".comments-panel");
      await expect(panel).toBeVisible();
      const fits = await panel.evaluate((element) => {
        const close = element.querySelector("header .comments-head-actions")!.lastElementChild!;
        const [outer, inner] = [element.getBoundingClientRect(), close.getBoundingClientRect()];
        const title = element.querySelector(".comments-title")!;
        return {
          title: title.textContent,
          cut: title.scrollWidth - title.clientWidth,
          overflow: element.scrollWidth - element.clientWidth,
          inside: inner.right <= outer.left + element.clientWidth && inner.width >= 28,
        };
      });
      expect(fits, `${lang} at ${width}`).toEqual({
        title: lang === "ru" ? "Комментарии" : "Comments", cut: 0, overflow: 0, inside: true,
      });
      await panel.locator("header .comments-head-actions > :last-child").click();
      await expect(panel).toHaveCount(0);
    }
  }
});
