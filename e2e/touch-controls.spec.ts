import { expect, type Locator, type Page } from "@playwright/test";
import { openBoard, register, seedConnector, seedObject } from "./helpers";
import { board, screenOf, test } from "./touch-helpers";

/** 44 px controls around a selected object on a touch screen (ADR-365 §7, UX-145). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 712, height: 1138 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];

async function select(page: Page, screen: { width: number; height: number }, type = "sticky_note") {
  await page.setViewportSize(screen);
  const account = await register(page, "touch-controls");
  const id = await seedObject(page, account.boardId, {
    type, x: 0, y: 0, width: 200, height: 200, content: "Повестка",
  });
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await page.waitForTimeout(400);
  const at = await screenOf(page, id);
  await page.touchscreen.tap(at.x, at.y);
  await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
  return id;
}

/** Controls a finger misses 21 px above, below, left or right of the middle. */
async function small(targets: Locator, across = true) {
  await expect(targets.first()).toBeVisible();
  const found: string[] = [];
  for (const target of await targets.all()) {
    if (!(await target.isVisible())) continue;
    await target.scrollIntoViewIfNeeded();
    const missed = await target.evaluate((node, across) => {
      const area = node.getBoundingClientRect();
      const x = area.left + area.width / 2;
      const y = area.top + area.height / 2;
      const steps = across ? [[0, -21], [0, 21], [-21, 0], [21, 0]] : [[0, -21], [0, 21]];
      const misses = steps.filter(([dx, dy]) => {
        const hit = document.elementFromPoint(x + dx!, y + dy!);
        return !hit || !(node === hit || node.contains(hit));
      });
      return misses.length ? `${node.getAttribute("aria-label") ?? node.textContent}: ${area.width}×${area.height}` : null;
    }, across);
    if (missed) found.push(missed);
  }
  return found;
}

for (const screen of SCREENS) {
  test(`the sheet, the bar and the object menu take a finger at ${screen.width}×${screen.height} (UX-145)`, async ({ page }) => {
    await select(page, screen);
    const strip = page.locator(".sticker-sheet, .sticky-bar").first();
    expect(await small(strip.getByRole("button"))).toEqual([]);
    const sheet = page.locator(".sticker-sheet");
    if (await sheet.isVisible()) {
      const box = (await sheet.boundingBox())!;
      expect(box.height, "not higher than it was with rows of 28 px").toBeLessThanOrEqual(125);
      expect(await sheet.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }

    await page.locator("[data-object-menu]").first().tap();
    const menu = page.locator(".context-menu").first();
    expect(await small(menu.locator(".context-menu-item, .rm-iconbtn, .context-menu-swatch"))).toEqual([]);
    const area = (await menu.boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(0);
    expect(area.x + area.width).toBeLessThanOrEqual(screen.width);
    expect(area.y + area.height).toBeLessThanOrEqual(screen.height);
    if (screen.height <= 640) expect(area.height, "rows of 36 px took 479 px").toBeLessThanOrEqual(480);
    expect(await menu.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

    await page.getByRole("menuitem", { name: "Цвет", exact: true }).tap();
    expect(await small(page.locator(".context-menu-swatch"))).toEqual([]);
    const colours = (await page.locator(".context-menu").last().boundingBox())!;
    expect(colours.x).toBeGreaterThanOrEqual(0);
    expect(colours.x + colours.width).toBeLessThanOrEqual(screen.width);
  });
}

for (const screen of [SCREENS[0]!, SCREENS[5]!]) {
  for (const type of ["shape", "text"]) test(`the bar of a ${type} takes a finger and keeps its words at ${screen.width}×${screen.height} (UX-145)`, async ({ page }) => {
    const id = await select(page, screen, type);
    const bar = page.locator(".sticky-bar");
    const area = (await bar.boundingBox())!;
    expect(area.x + area.width).toBeLessThanOrEqual(screen.width);
    const object = await screenOf(page, id);
    expect(object.x > area.x && object.x < area.x + area.width && object.y > area.y && object.y < area.y + area.height, "the bar covers the object").toBe(false);
    expect(await small(bar.getByRole("button"))).toEqual([]);
    const cut = await bar.locator(".rm-btn-label").evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent));
    expect(cut).toEqual([]);
  });
}

for (const type of ["shape", "text", "line"]) {
  test(`the bar of a ${type} at the right edge stays on the screen (UX-145)`, async ({ page }) => {
    await page.setViewportSize(SCREENS[2]!);
    const account = await register(page, "touch-controls");
    const seed = (x: number) => seedObject(page, account.boardId, {
      type: type === "text" ? "text" : "shape", x, y: 0, width: 120, height: 60, content: "Да",
    });
    await seed(-900);
    const from = await seed(-60);
    const to = await seed(120);
    if (type === "line") await seedConnector(page, account.boardId, from, to);
    await openBoard(page, account.slug, { lang: "ru" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(type === "line" ? 4 : 3);
    await page.waitForTimeout(400);
    const start = await screenOf(page, from);
    const at = await screenOf(page, to);
    await page.touchscreen.tap(type === "line" ? (start.x + at.x) / 2 : at.x, at.y);
    const area = (await page.locator(".sticky-bar").boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(0);
    expect(area.x + area.width).toBeLessThanOrEqual(SCREENS[2]!.width);
  });
}

test("the properties of a selection take a finger (UX-145)", async ({ page }) => {
  await select(page, SCREENS[0]!);
  await page.locator("[data-object-menu]").first().tap();
  await page.getByRole("menuitem", { name: /^Свойства/ }).tap();
  const panel = page.locator(".inspector");
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400);
  expect(await small(panel.locator(".inspector-head .rm-iconbtn, .selection-row .rm-iconbtn, .prop-swatch, .properties-frequent .rm-btn"))).toEqual([]);
  expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});
