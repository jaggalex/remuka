import { expect, test, type Locator, type Page } from "@playwright/test";
import { freshBoard, openBoard, register, seedNote, seedObject } from "./helpers";
import { board, screenOf, type Point } from "./touch-helpers";

/** Bars and menus that were missing with a mouse and a keyboard too (ADR-364, PKG-03). */

interface Layout {
  id: string; left: number; top: number; width: number; height: number; headerHeight: number; laneStrip: number;
  columns: { id: string; left: number; width: number }[];
  placements: { cardId: string; x: number; y: number }[];
}

const layout = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { layouts: Layout[] } }).__remo.layouts[0]!);
const at = (page: Page, point: Point): Promise<Point> =>
  page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: { camera: Point & { zoom: number } } }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom, y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom };
  }, point);
const selected = async (page: Page) => (await board(page)).selectedIds;
const menu = (page: Page) => page.locator(".context-menu").first();
const rows = (surface: Locator) =>
  surface.locator('[role^="menuitem"]').evaluateAll((items) => items.map((item) => item.getAttribute("data-command") ?? item.textContent));

/** Choose two objects: a click, then a click with Shift. */
async function choosePair(page: Page, first: string, second: string): Promise<Point> {
  const one = await screenOf(page, first);
  const two = await screenOf(page, second);
  await page.mouse.click(one.x, one.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(two.x, two.y);
  await page.keyboard.up("Shift");
  await expect.poll(() => selected(page)).toEqual([first, second]);
  return one;
}

test("a selection inside a frame has the same bar, and its Align works (UX-108)", async ({ page }) => {
  const account = await register(page, "menu-entries");
  const frame = await seedObject(page, account.boardId, { type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Раздел" });
  const first = await seedNote(page, account.boardId, { x: -140, y: -40 }, undefined, "", frame);
  const second = await seedNote(page, account.boardId, { x: 120, y: 60 }, undefined, "", frame);
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(3);
  await choosePair(page, first, second);

  const bar = page.locator(".arrange-bar");
  for (const name of [/^Выделение по типам/, "Выровнять", /^Упорядочить/, "Сгруппировать", /^Фон/, "Ещё действия"]) {
    await expect(bar.getByRole("button", { name }).first()).toBeEnabled();
  }
  await bar.getByRole("button", { name: "Выровнять", exact: true }).click();
  await page.getByRole("button", { name: "По верхнему краю", exact: true }).click();
  const top = async (id: string) => (await board(page)).widgets.find((widget) => widget.id === id)!.y;
  await expect.poll(async () => await top(first) === await top(second)).toBe(true);
  expect(await top(frame)).toBe(0);
});

test("a chosen group keeps its bar with Ungroup in the group's place (UX-107)", async ({ page }) => {
  const account = await register(page, "menu-entries");
  const first = await seedNote(page, account.boardId, { x: -140, y: 0 });
  const second = await seedObject(page, account.boardId, { type: "shape", x: 140, y: 0, width: 160, height: 160 });
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
  const one = await choosePair(page, first, second);
  const bar = page.locator(".arrange-bar");
  await bar.getByRole("button", { name: "Сгруппировать", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await selected(page)).length).toBe(0);
  await page.mouse.click(one.x, one.y);
  await expect.poll(async () => (await selected(page)).length).toBeGreaterThan(1);
  await expect(bar.getByRole("button", { name: "Выровнять", exact: true })).toBeDisabled();
  await bar.getByRole("button", { name: "Разгруппировать", exact: true }).click();
  await expect(bar.getByRole("button", { name: "Сгруппировать", exact: true })).toBeVisible();
});

test("the whole kanban's menu opens from its own places, with the mouse and the keyboard (UX-061)", async ({ page }) => {
  await freshBoard(page, "menu-entries");
  const kanban = await layout(page);
  // The corner above the lane titles belongs to no column and to no lane.
  const corner = await at(page, { x: kanban.left + kanban.laneStrip / 2, y: kanban.top + kanban.headerHeight / 2 });
  await page.mouse.click(corner.x, corner.y, { button: "right" });
  await expect(menu(page)).toBeVisible();
  const list = await rows(menu(page));
  expect(list).toEqual(expect.arrayContaining(["copy", "lock", "properties", "delete", "kanban.column.add", "kanban.lane.add"]));
  expect(await selected(page)).toEqual([kanban.id]);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  expect(await selected(page)).toEqual([kanban.id]);
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  expect(await rows(menu(page))).toEqual(list);
});

test("a kanban card has one menu, with its colour, whichever way it is opened (UX-062)", async ({ page }) => {
  await freshBoard(page, "menu-entries");
  const card = (await layout(page)).placements[0]!;
  const point = await at(page, card);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(menu(page)).toBeVisible();
  const list = await rows(menu(page));
  expect(list).toEqual(expect.arrayContaining(["copy", "editText", "kanban.card.color", "lock", "properties", "delete"]));
  expect(await selected(page)).toEqual([card.cardId]);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  expect(await rows(menu(page))).toEqual(list);
});
