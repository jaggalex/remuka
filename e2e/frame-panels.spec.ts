import { expect, test, type Page } from "@playwright/test";
import {
  ensureProperties,
  openBoard,
  register,
  seedConnector,
  seedNote,
  seedObject,
  settleCamera,
} from "./helpers";
import { board, screenOf, type Point } from "./touch-helpers";

/** Panels and bars of a frame, a slide, a table and a kanban (ADR-379, PKG-12). */

const selected = async (page: Page) => (await board(page)).selectedIds.sort();
const box = async (page: Page, id: string) => (await board(page)).widgets.find((widget) => widget.id === id);
const columns = (page: Page) => page.evaluate(() =>
  (window as unknown as { __remo: { layouts: { columns: unknown[] }[] } }).__remo.layouts[0]!.columns.length);

const at = (page: Page, point: Point): Promise<Point> =>
  page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: { camera: Point & { zoom: number } } }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom, y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom };
  }, point);

async function marquee(page: Page, from: Point, to: Point): Promise<void> {
  const [start, end] = [await at(page, from), await at(page, to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

async function ready(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Стикер", exact: true })).toBeEnabled();
}

async function remove(page: Page): Promise<void> {
  await page.keyboard.press("Delete");
  await page.getByRole("alertdialog", { name: "Удаление" }).getByRole("button", { name: "Удалить", exact: true }).click();
}

async function room(page: Page, objects: number): Promise<void> {
  await ready(page);
  await expect.poll(async () => (await board(page)).widgets.length).toBe(objects);
  await settleCamera(page);
}

/** Two objects in a frame with a line between them, and one outside. */
async function framed(page: Page, tag: string, locked = false) {
  const account = await register(page, tag);
  const frame = await seedObject(page, account.boardId, { type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Раздел" });
  const a = await seedNote(page, account.boardId, { x: -160, y: 20 }, undefined, "a", frame);
  const b = await seedNote(page, account.boardId, { x: 160, y: 20 }, undefined, "b", frame);
  const out = await seedNote(page, account.boardId, { x: 560, y: 0 }, undefined, "out");
  // Far away, so the opening view leaves bare canvas around the frame.
  await seedNote(page, account.boardId, { x: -900, y: -600 }, undefined, "far");
  const line = await seedConnector(page, account.boardId, a, b);
  await openBoard(page, account.slug, { lang: "ru" });
  await room(page, 6);
  if (locked) {
    const edge = await at(page, { x: 0, y: -190 });
    await page.mouse.click(edge.x, edge.y);
    await expect.poll(() => selected(page)).toEqual([frame]);
    await page.keyboard.press("ControlOrMeta+Shift+l");
    await expect(page.locator(".badge-lock").first()).toBeVisible();
    await page.keyboard.press("Escape");
  }
  return { account, frame, a, b, out, line };
}

test("a marquee around a frame selects it, moves and deletes it once (UX-101)", async ({ page }) => {
  const { frame, a, out } = await framed(page, "marquee-frame");
  await marquee(page, { x: -420, y: -300 }, { x: 700, y: 320 });
  await expect.poll(() => selected(page)).toEqual([frame, out].sort());

  const before = { frame: (await box(page, frame))!, a: (await box(page, a))! };
  const grip = await at(page, { x: 0, y: -170 });
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x - 60, grip.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await box(page, frame))!.x).toBeLessThan(before.frame.x);
  const step = (await box(page, frame))!.x - before.frame.x;
  expect((await box(page, a))!.x - before.a.x).toBeCloseTo(step);

  await remove(page);
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await board(page)).widgets.length).toBe(6);
  await page.keyboard.press("Escape");
  await expect.poll(() => selected(page)).toEqual([]);
});

test("a marquee that only crosses a frame still selects the contents (UX-101)", async ({ page }) => {
  const { a, b, line } = await framed(page, "marquee-inside");
  await marquee(page, { x: -420, y: -300 }, { x: 290, y: 170 });
  await expect.poll(() => selected(page)).toEqual([a, b, line].sort());
  await page.keyboard.press("Escape");
  await marquee(page, { x: -420, y: -300 }, { x: -40, y: 320 });
  await expect.poll(() => selected(page)).toEqual([a]);
});

test("a marquee takes a locked frame with its contents, and Delete leaves the frame (UX-101)", async ({ page }) => {
  const { frame, a, b, line } = await framed(page, "marquee-locked", true);
  await marquee(page, { x: -420, y: -300 }, { x: 400, y: 320 });
  await expect.poll(() => selected(page)).toEqual([a, b, frame, line].sort());
  await remove(page);
  await expect.poll(async () => (await board(page)).widgets.map((widget) => widget.id)).not.toContain(a);
  expect(await box(page, frame)).toBeTruthy();
});

test("a slide's width and height can be read, clicked and taken back by one undo (UX-100, UX-102)", async ({ page }) => {
  const account = await register(page, "slide-size");
  await openBoard(page, account.slug, { lang: "ru" });
  await ready(page);
  await page.keyboard.press("f");
  const canvas = (await page.locator(".layer.overlay").boundingBox())!;
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  const id = (await board(page)).widgets[0]!.id;
  await page.keyboard.press("Escape");
  const middle = await screenOf(page, id);
  await page.mouse.click(middle.x, middle.y);
  await ensureProperties(page);
  const panel = page.locator("aside.deck-slide-inspector");
  await panel.locator("summary", { hasText: "Размер и имя фрейма" }).click();
  const width = panel.getByRole("spinbutton", { name: "Ширина" });
  const height = panel.getByRole("spinbutton", { name: "Высота" });
  for (const field of [width, height]) {
    const shown = await field.evaluate((input: HTMLInputElement) => ({ room: input.clientWidth, text: input.scrollWidth }));
    expect(shown.room).toBeGreaterThan(48);
    expect(shown.text).toBeLessThanOrEqual(shown.room);
  }
  const was = (await box(page, id))!.width;
  await width.click();
  await expect(width).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("800");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await box(page, id))!.width).toBe(800);
  // Leaving the field writes nothing more, so one undo is enough, however slow the person is.
  await page.waitForTimeout(600);
  await page.keyboard.press("Tab");
  const spot = await screenOf(page, id);
  await page.mouse.click(spot.x, spot.y);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await box(page, id))!.width).toBe(was);

  // Every section of the panel starts at one line.
  const left = (selector: string) => panel.locator(selector).first().evaluate((element) => element.getBoundingClientRect().left);
  expect(await left(".section-panel")).toBe(await left(".deck-slide-size"));
});

test("the kanban bar takes a click, clear of the badge, and names in Russian (UX-070, UX-104)", async ({ page }) => {
  const account = await register(page, "kanban-bar");
  await openBoard(page, account.slug, { lang: "ru", template: "kanban-framework" });
  await ready(page);
  for (const size of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 1024, height: 700 }]) {
    await page.setViewportSize(size);
    await settleCamera(page);
    await page.keyboard.press("Escape");
    const corner = await page.evaluate(() => {
      const probe = (window as unknown as { __remo: { layouts: { left: number; top: number; laneStrip: number; headerHeight: number }[] } }).__remo.layouts[0]!;
      return { x: probe.left + probe.laneStrip / 2, y: probe.top + probe.headerHeight / 2 };
    });
    const point = await at(page, corner);
    await page.mouse.click(point.x, point.y);
    const bar = page.locator(".kanban-bar");
    await expect(bar).toBeVisible();
    const [barBox, badge, rail] = await Promise.all([bar, page.locator(".selection-badge"), page.locator(".tool-rail")]
      .map(async (item) => (await item.boundingBox())!));
    expect(barBox!.y).toBeGreaterThanOrEqual(badge!.y + badge!.height);
    expect(barBox!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);
    const before = await columns(page);
    await bar.getByRole("button", { name: "+ колонка" }).click();
    await expect.poll(() => columns(page)).toBe(before + 1);
  }
  await ensureProperties(page);
  const panel = page.locator("aside.inspector .kanban-state");
  await expect(panel.locator(".chip").filter({ hasText: /^Новая колонка/ })).toHaveCount(3);
  await panel.getByRole("button", { name: "+ колонка" }).click();
  await panel.getByRole("button", { name: "+ дорожка" }).click();
  await expect(panel.locator(".chip").filter({ hasText: /^Новая колонка/ })).toHaveCount(4);
  const names = await page.evaluate(() => JSON.stringify((window as unknown as { __remo: { layouts: unknown[] } }).__remo.layouts));
  expect(names).not.toMatch(/New (column|swimlane)/);
});

test("a row's menu turns its heading like a column's does (UX-103)", async ({ page }) => {
  const account = await register(page, "row-heading");
  await seedObject(page, account.boardId, { type: "frame", x: 0, y: 0, width: 800, height: 500, title: "Таблица" });
  await openBoard(page, account.slug, { lang: "ru" });
  await room(page, 1);
  const edge = await at(page, { x: 0, y: -230 });
  await page.mouse.click(edge.x, edge.y);
  await ensureProperties(page);
  await page.locator(".section-panel").getByRole("radio", { name: "Таблица", exact: true }).click();
  await page.locator(".canvas-hud button").last().click();
  await settleCamera(page);
  const heading = page.getByRole("button", { name: "Строки: Строка 1", exact: true });
  await heading.click();
  await heading.click({ button: "right" });
  const menu = page.locator(".context-menu").first();
  await menu.getByRole("menuitem", { name: "Ещё", exact: true }).click();
  const turn = page.getByRole("menuitemcheckbox", { name: "Вертикальный заголовок" })
    .or(page.getByRole("menuitem", { name: "Вертикальный заголовок" }));
  await expect(turn).toBeVisible();
  await turn.click();
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as unknown as {
    __remo: { widgets: { layout?: { rows?: unknown } }[] };
  }).__remo.widgets[0]!.layout?.rows))).toContain("\"vertical\":true");
});

test("only notes and cards offer tags in the panel (UX-087)", async ({ page }) => {
  const account = await register(page, "no-shape-tags");
  const shape = await seedObject(page, account.boardId, { type: "shape", x: -200, y: 0, width: 160, height: 160 });
  const note = await seedNote(page, account.boardId, { x: 200, y: 0 });
  await openBoard(page, account.slug, { lang: "ru" });
  await room(page, 2);
  await ensureProperties(page);
  await settleCamera(page);
  const tags = page.locator("aside.inspector .tags-fold");
  const pick = async (id: string) => {
    const point = await screenOf(page, id);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => selected(page)).toEqual([id]);
  };
  await pick(shape);
  await expect(tags).toHaveCount(0);
  await pick(note);
  await expect(tags).toHaveCount(1);
});
