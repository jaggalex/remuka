import { expect, test, type Locator, type Page } from "@playwright/test";
import { enableLink, openBoard, register } from "./helpers";

/** Popup menus under a finger on phones and tablets (ADR-359, audit package PKG-02). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const PHONES = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

async function room(page: Page, tag: string) {
  const account = await register(page, tag);
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  return account;
}

/** The part of a surface that leaves the screen, in pixels; an empty object when none does. */
async function outside(page: Page, surface: Locator): Promise<Record<string, number>> {
  const box = (await surface.boundingBox())!;
  const view = page.viewportSize()!;
  const over = {
    left: -box.x,
    top: -box.y,
    right: box.x + box.width - view.width,
    bottom: box.y + box.height - view.height,
  };
  return Object.fromEntries(Object.entries(over).filter(([, value]) => value > 0.5));
}

/** Controls that stay covered or off the screen after scrolling what is inside the surface. */
async function unreachable(surface: Locator, controls: string): Promise<string[]> {
  return surface.evaluate((element, selector) => {
    const bad: string[] = [];
    for (const control of element.querySelectorAll<HTMLElement>(selector)) {
      control.scrollIntoView({ block: "center" });
      window.scrollTo(0, 0);
      const box = control.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!hit || !(control.contains(hit) || hit.contains(control))) {
        bad.push(control.getAttribute("aria-label") ?? control.textContent ?? "?");
      }
    }
    return bad;
  }, controls);
}

/** Draw a shape with the rail and wait for its bar. */
async function shapeWithBar(page: Page): Promise<Locator> {
  const view = page.viewportSize()!;
  await page.locator(".tool-rail").getByRole("button", { name: "Фигура", exact: true }).tap();
  // The rail waits 400 ms for a second press before it arms a series tool.
  await page.waitForTimeout(600);
  await page.touchscreen.tap(view.width * 0.6, view.height * 0.6);
  const bar = page.locator(".shape-selection-bar");
  await expect(bar).toBeVisible();
  return bar;
}

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 820, height: 1180 }]) {
  test(`a new table opens no menu; its view menu closes on a tap past it at ${viewport.width} (UX-152)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await room(page, "touch-table");
    await page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Таблица", exact: true }).tap();
    // The row creates the table at once, without a second tap on the board.
    const badge = page.locator(".section-view-badge");
    await expect(badge).toHaveCount(1);
    await page.waitForTimeout(400);
    const list = page.locator('.rm-menu[role="menu"]');
    await expect(list).toHaveCount(0);

    // The rail may cover the new badge; the whole table on the screen uncovers it.
    await page.getByRole("button", { name: "Вписать" }).first().tap();
    await page.waitForTimeout(500);
    await badge.tap();
    await expect(list).toBeVisible();
    expect(await outside(page, list)).toEqual({});
    await page.touchscreen.tap(viewport.width * 0.6, viewport.height * 0.8);
    await expect(list).toHaveCount(0);
    await badge.tap();
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
  });
}

test("the Run menu stays on a phone screen for a member and for a guest (UX-154)", async ({ page, browser }) => {
  await page.setViewportSize(PHONES[0]!);
  const account = await room(page, "touch-run");
  const list = page.getByRole("menu", { name: "Провести", exact: true });
  for (const viewport of PHONES) {
    await page.setViewportSize(viewport);
    await page.getByRole("button", { name: "Провести", exact: true }).tap();
    await expect(list).toBeVisible();
    expect(await outside(page, list), `member at ${viewport.width}`).toEqual({});
    expect(await unreachable(list, '[role^="menuitem"]'), `member at ${viewport.width}`).toEqual([]);
    await page.getByRole("button", { name: "Провести", exact: true }).tap();
    await expect(list).toHaveCount(0);
  }

  await enableLink(page, account.boardId);
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: PHONES[0], locale: "ru-RU" });
  const guest = await context.newPage();
  await guest.goto(`/r/${account.slug}?lang=ru`);
  const sheet = guest.getByRole("dialog", { name: "Как вас подписать?" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("textbox").fill("Гость");
  await sheet.getByRole("textbox").press("Enter");
  await expect(sheet).toHaveCount(0);
  const guestList = guest.getByRole("menu", { name: "Провести", exact: true });
  await guest.getByRole("button", { name: "Провести", exact: true }).tap();
  await expect(guestList).toBeVisible();
  expect(await outside(guest, guestList), "guest").toEqual({});
  expect(await unreachable(guestList, '[role^="menuitem"]'), "guest").toEqual([]);
  await context.close();
});

test("the account menu scrolls when a phone lies on its side (UX-135)", async ({ page }) => {
  await room(page, "touch-account");
  for (const viewport of PHONES) {
    await page.setViewportSize(viewport);
    await page.locator(".account-button").tap();
    const surface = page.locator(".topbar-account .rm-popover");
    await expect(surface).toBeVisible();
    expect(await outside(page, surface), `at ${viewport.width}`).toEqual({});
    expect(await unreachable(surface, ".account-item, .account-who"), `at ${viewport.width}`).toEqual([]);
    await page.locator(".account-button").tap();
    await expect(surface).toHaveCount(0);
  }
});

for (const viewport of PHONES) {
  test(`shape style and border windows stay on the screen at ${viewport.width} (UX-140)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await room(page, "touch-shape");
    const bar = await shapeWithBar(page);
    for (const name of [/^Стиль фигуры/, /^Рамка/]) {
      await bar.getByRole("button", { name }).first().tap();
      const surface = bar.locator(".rm-popover");
      await expect(surface).toBeVisible();
      expect(await outside(page, surface), String(name)).toEqual({});
      expect(await unreachable(surface, "button"), String(name)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(surface).toHaveCount(0);
    }
  });

  test(`every row of «Ещё действия» is reachable at ${viewport.width}×${viewport.height} (UX-073)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await room(page, "touch-more");
    await shapeWithBar(page);
    await page.keyboard.press("Alt+Enter");
    const panel = page.locator("aside.inspector");
    await expect(panel).toBeVisible();
    const more = panel.getByRole("button", { name: "Ещё действия", exact: true });
    for (const summary of await panel.locator("summary").all()) {
      if (await more.isVisible()) break;
      await summary.tap();
    }
    await more.tap();
    const list = page.getByRole("menu", { name: "Ещё действия", exact: true });
    await expect(list).toBeVisible();
    expect(await outside(page, list)).toEqual({});
    expect(await unreachable(list, '[role^="menuitem"]')).toEqual([]);
    await list.getByRole("menuitem", { name: "Снять выделение", exact: true }).tap();
    await expect(list).toHaveCount(0);
  });
}
