import { expect, test, type Page } from "@playwright/test";
import { boardWithNote, centreOf, probe, unreachableRows } from "./popup-helpers";

/**
 * The object menu and its submenus: one placement and one dismissal rule (ADR-359, audit
 * package PKG-02).
 *
 * The scenarios ask what a person asks: is every row on the screen and mine to press, does
 * the menu go away when I am done with it, and does it stay while I am on my way into it.
 */

/** Scroll the board until the note's centre stands at the given screen point. */
async function bringTo(page: Page, id: string, x: number, y: number): Promise<void> {
  const at = await centreOf(page, id);
  await page.mouse.move(700, 450);
  await page.mouse.wheel(at.x - x, at.y - y);
  await expect.poll(async () => {
    const now = await centreOf(page, id);
    return Math.abs(now.x - x) + Math.abs(now.y - y);
  }).toBeLessThan(4);
}

const menu = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });
const row = (page: Page, of: string, name: string) =>
  menu(page, of).getByRole("menuitem", { name, exact: true });

async function openThirdLevel(page: Page, id: string, item: string): Promise<void> {
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu(page, "Стикер")).toBeVisible();
  await row(page, "Стикер", "Текст").hover();
  await expect(menu(page, "Текст")).toBeVisible();
  await row(page, "Текст", item).hover();
  await expect(menu(page, item)).toBeVisible();
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }]) {
  test(`three menu levels never cover each other at ${viewport.width} (UX-058, UX-059)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const id = await boardWithNote(page, "levels");
    for (const x of [200, viewport.width / 2, viewport.width - 200]) {
      await bringTo(page, id, x, 300);
      await openThirdLevel(page, id, "Размер текста");
      await expect(page.locator(".context-menu")).toHaveCount(3);
      expect(await unreachableRows(page), `menu opened at x=${x}`).toEqual([]);
      await page.mouse.move(700, 890);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(page.locator(".context-menu")).toHaveCount(0);
    }

    // The rows beside the open list still work: another list, then a command.
    await openThirdLevel(page, id, "Размер текста");
    await row(page, "Текст", "Выравнивание текста").hover();
    await expect(menu(page, "Выравнивание текста")).toBeVisible();
    await expect(menu(page, "Размер текста")).toHaveCount(0);
    expect(await unreachableRows(page)).toEqual([]);
    await row(page, "Текст", "Очистить содержимое").click();
    await expect(page.locator(".context-menu")).toHaveCount(0);
  });
}

test("a submenu stays while the pointer travels to it diagonally (UX-080)", async ({ page }) => {
  const id = await boardWithNote(page, "diagonal");
  for (const x of [500, 1300]) {
    await bringTo(page, id, x, 300);
    for (const [from, to] of [
      ["Поворот", "Сбросить поворот"],
      ["Порядок", "На задний план"],
      ["Текст", "Очистить содержимое"],
    ] as const) {
      const at = await centreOf(page, id);
      await page.mouse.click(at.x, at.y, { button: "right" });
      const start = (await row(page, "Стикер", from).boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await expect(menu(page, from)).toBeVisible();
      const end = (await row(page, from, to).boundingBox())!;
      const [sx, sy] = [start.x + start.width / 2, start.y + start.height / 2];
      const [ex, ey] = [end.x + end.width / 2, end.y + end.height / 2];
      for (let step = 1; step <= 25; step += 1) {
        await page.mouse.move(sx + ((ex - sx) * step) / 25, sy + ((ey - sy) * step) / 25);
        await page.waitForTimeout(12);
      }
      await expect(menu(page, from), `${from} → ${to} at x=${x}`).toBeVisible();
      await expect(menu(page, "Стикер")).toBeVisible();
      // Resting inside the submenu keeps it: nothing was left pending on the way.
      await page.waitForTimeout(500);
      await expect(menu(page, from)).toBeVisible();
      await page.mouse.click(700, 880);
      await expect(page.locator(".context-menu")).toHaveCount(0);
    }
  }

  // Moving down the parent list is a choice, not a trip into the submenu.
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await row(page, "Стикер", "Текст").hover();
  await expect(menu(page, "Текст")).toBeVisible();
  await row(page, "Стикер", "Поворот").hover();
  await expect(menu(page, "Поворот")).toBeVisible();
  await expect(menu(page, "Текст")).toHaveCount(0);
});

test("a row left waiting in a closed menu does not act in the next one (UX-080)", async ({ page }) => {
  const id = await boardWithNote(page, "waiting");
  await bringTo(page, id, 500, 300);
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y, { button: "right" });
  const start = (await row(page, "Стикер", "Текст").boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await expect(menu(page, "Текст")).toBeVisible();
  await page.mouse.move(start.x + start.width / 2 + 2, start.y + start.height / 2);
  // One step towards the submenu, stopping on a row below.
  const other = (await row(page, "Стикер", "Порядок").boundingBox())!;
  await page.mouse.move(other.x + other.width - 12, other.y + other.height / 2);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".context-menu")).toHaveCount(0);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu(page, "Стикер")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator(".context-menu")).toHaveCount(1);
});

test("scrolling or zooming the board closes the object menu (UX-082)", async ({ page }) => {
  const id = await boardWithNote(page, "wheel");
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu(page, "Стикер")).toBeVisible();
  // The wheel over the menu belongs to the menu.
  await row(page, "Стикер", "Текст").hover();
  await page.mouse.wheel(0, 100);
  await expect(menu(page, "Стикер")).toBeVisible();
  await page.mouse.move(120, 820);
  await page.mouse.wheel(0, 200);
  await expect(page.locator(".context-menu")).toHaveCount(0);

  const again = await centreOf(page, id);
  await page.mouse.click(again.x, again.y, { button: "right" });
  await expect(menu(page, "Стикер")).toBeVisible();
  await page.mouse.move(120, 820);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(page.locator(".context-menu")).toHaveCount(0);
});

test("a right-button pan moves the board and opens no menu (UX-110)", async ({ page }) => {
  const id = await boardWithNote(page, "right-pan");
  const note = await centreOf(page, id);
  for (const start of [{ x: 1150, y: 250 }, note]) {
    const before = (await probe(page)).camera;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(start.x + 60, start.y + 40, { steps: 4 });
    await page.mouse.move(start.x + 120, start.y + 80, { steps: 4 });
    await page.mouse.up({ button: "right" });
    await expect.poll(async () => (await probe(page)).camera.x).toBeLessThan(before.x);
    await page.waitForTimeout(200);
    await expect(page.locator(".context-menu")).toHaveCount(0);
    expect((await probe(page)).selectedIds).toEqual([]);
    await page.mouse.move(start.x + 120, start.y + 80);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(start.x, start.y, { steps: 4 });
    await page.mouse.up({ button: "right" });
  }
  // Windows sends `contextmenu` after the release: the same rule holds in that order.
  const windowsOrder = (travel: number) => page.evaluate(({ x, y, travel }) => {
    const canvas = document.querySelector(".layer.overlay")!;
    const send = (type: string, dx: number) => document.body.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: type === "pointermove" ? -1 : 2, clientX: x + dx, clientY: y }));
    send("pointerdown", 0);
    send("pointermove", travel);
    send("pointerup", travel);
    canvas.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2, clientX: x + travel, clientY: y }));
  }, { ...note, travel });
  await windowsOrder(90);
  await page.waitForTimeout(200);
  await expect(page.locator(".context-menu")).toHaveCount(0);
  await windowsOrder(0);
  await expect(page.locator(".context-menu")).toHaveCount(1);
  await page.keyboard.press("Escape");
  // A press without travel is still the menu's.
  const at = await centreOf(page, id);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu(page, "Стикер")).toBeVisible();
});
