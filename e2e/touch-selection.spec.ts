import { expect, test, type Locator, type Page } from "@playwright/test";
import { layoutTable, type Widget } from "@remo/model";
import { freshBoard, openBoard, register, seedNote, seedObject } from "./helpers";
import { bareCanvas, board, hold, rowsOutOfReach, screenOf, touch, type Point } from "./touch-helpers";

/** Cards, cells, ranges, connector points and open menus under a finger (ADR-364, PKG-03). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 712, height: 1138 },
  { width: 1138, height: 712 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];

interface Probe {
  camera: Point & { zoom: number };
  layouts: {
    id: string; columns: { id: string; left: number; width: number }[]; lanes: { top: number; height: number }[];
    placements: { cardId: string; x: number; y: number; width: number; height: number }[];
  }[];
  widgets: { id: string; type: string; layout: { rows: unknown[]; columns: unknown[] } | null }[];
}
const probe = <T>(page: Page, read: (remo: Probe) => T): Promise<T> =>
  page.evaluate(`(${read.toString()})(window.__remo)`) as Promise<T>;

const onScreen = (page: Page, at: Point): Promise<Point> =>
  page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: Probe }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom, y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom };
  }, at);
/** The first of these board points that no bar or panel covers. */
async function uncovered(page: Page, points: Point[]): Promise<Point> {
  for (const point of points) {
    const at = await onScreen(page, point);
    if (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y) === document.querySelector(".layer.overlay"), at)) return at;
  }
  throw new Error("every point is covered");
}

const tap = (page: Page, at: Point) => page.touchscreen.tap(at.x, at.y);
const selected = async (page: Page) => (await board(page)).selectedIds;
const more = (page: Page) => page.locator("[data-object-menu]");
const menu = (page: Page) => page.locator(".context-menu").first();
const row = (page: Page, command: string) => page.locator(`.context-menu [data-command="${command}"]`);
const rows = (surface: Locator) =>
  surface.locator('[role^="menuitem"]').evaluateAll((items) => items.map((item) => item.getAttribute("data-command") ?? item.textContent));
/** Two taps closer than this are one double tap. */
const settle = (page: Page) => page.waitForTimeout(500);

for (const screen of SCREENS) {
  test.describe(`${screen.width}×${screen.height}`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(screen));

    test("a card, a cell and the whole kanban open their menus (UX-125, UX-061, UX-062)", async ({ page }) => {
      await freshBoard(page, "touch-selection");
      await settle(page);
      const kanban = (await probe(page, (remo) => remo.layouts))[0]!;
      const cards = await Promise.all(kanban.placements.map(async (card) => ({ ...card, at: await onScreen(page, card) })));
      const at = await uncovered(page, cards.map(({ x, y }) => ({ x, y })));
      const card = cards.find((entry) => Math.abs(entry.at.x - at.x) < 1 && Math.abs(entry.at.y - at.y) < 1)!;
      await tap(page, at);
      await expect.poll(() => selected(page)).toEqual([card.cardId]);
      await more(page).tap();
      const list = await rows(menu(page));
      expect(list).toEqual(expect.arrayContaining(["kanban.card.color", "editText", "lock", "properties", "delete", "select.many"]));
      expect(await rowsOutOfReach(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(menu(page)).toHaveCount(0);
      await hold(page, at);
      await expect(menu(page)).toBeVisible();
      expect(await rows(menu(page))).toEqual(list);
      await page.keyboard.press("Escape");

      // Between the cards of a cell and round them, where neither a card nor its «+» stands.
      const cells = kanban.columns.flatMap((column) => kanban.lanes.flatMap((lane) =>
        [0.97, 0.9, 0.75, 0.6, 0.5, 0.25].flatMap((down) => [0.5, 0.96, 0.04].map((across) => (
          { x: column.left + column.width * across, y: lane.top + lane.height * down })))
          .filter((point) => kanban.placements.every((entry) =>
            Math.abs(entry.y - point.y) > entry.height / 2 + 4 || Math.abs(entry.x - point.x) > entry.width / 2 + 4))));
      const cell = await uncovered(page, cells);
      await hold(page, cell);
      await expect(row(page, "kanban.card.add")).toBeVisible();
      await row(page, "kanban.menu").tap();
      await expect(row(page, "lock")).toBeVisible();
      expect(await rows(menu(page))).toEqual(expect.arrayContaining(["kanban.column.add", "kanban.lane.add", "copy", "properties", "delete"]));
      expect(await selected(page)).toEqual([kanban.id]);
      expect(await rowsOutOfReach(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(menu(page)).toHaveCount(0);
      await more(page).tap();
      await expect(row(page, "kanban.lane.add")).toBeVisible();
    });

    test("one finger stretches a range of table cells (UX-149)", async ({ page }) => {
      const account = await register(page, "touch-selection");
      const id = await seedObject(page, account.boardId, { type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Таблица" });
      await openBoard(page, account.slug, { lang: "ru" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
      await settle(page);
      await tap(page, await screenOf(page, id));
      await more(page).tap();
      await page.getByRole("menuitem", { name: /^Раздел/ }).tap();
      await row(page, "frame.toTable").or(page.locator('[data-command="frame.toTable"]')).first().tap();
      const apply = page.locator(".section-layout-card").getByRole("button", { name: "Применить", exact: true });
      await apply.or(page.locator(".table-headers")).first().waitFor();
      if (await apply.isVisible()) await apply.tap();
      await expect(page.locator(".table-headers")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect.poll(() => selected(page)).toEqual([]);
      await settle(page);

      const table = await probe(page, (remo) => remo.widgets[0]!) as unknown as Widget;
      const cells = layoutTable(table, [])!.cells
        .map(({ rect }) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }));
      const first = await uncovered(page, cells);
      await tap(page, first);
      await expect.poll(() => selected(page)).toEqual([id]);
      await settle(page);
      const before = await board(page);
      const far = await uncovered(page, [...cells].reverse());
      // Not a chosen cell: the same finger moves the board.
      await touch(page, [{ from: first, to: { x: first.x + 40, y: first.y + 30 } }]);
      expect((await board(page)).camera).not.toEqual(before.camera);
      await touch(page, [{ from: { x: first.x + 40, y: first.y + 30 }, to: first }]);

      await tap(page, first);
      await settle(page);
      const chosen = await board(page);
      await touch(page, [{ from: first, to: far }]);
      expect((await board(page)).camera, "the board stays").toEqual(chosen.camera);
      await hold(page, first);
      await expect(row(page, "table.cell.merge")).toBeVisible();
      expect(await rowsOutOfReach(page)).toEqual([]);
      expect(await selected(page)).toEqual([id]);
    });

    test("connector points of a chosen object are in sight and draw a line (UX-153)", async ({ page }) => {
      const account = await register(page, "touch-selection");
      const id = await seedObject(page, account.boardId, { type: "text", x: -120, y: -100, width: 240, height: 60, content: "Повестка" });
      const note = await seedNote(page, account.boardId, { x: 120, y: 260 });
      await openBoard(page, account.slug, { lang: "ru" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
      await settle(page);
      await tap(page, await screenOf(page, id));
      await expect.poll(() => selected(page)).toEqual([id]);
      const zoom = (await board(page)).camera.zoom;
      const edge = await onScreen(page, { x: -120, y: -100 + 30 });
      /** Painted pixels of the overlay in a square around a screen point. */
      const painted = (at: Point) => page.evaluate(({ x, y }) => {
        const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
        const rect = canvas.getBoundingClientRect();
        const scale = canvas.width / rect.width;
        const data = canvas.getContext("2d")!.getImageData((x - rect.left - 4) * scale, (y - rect.top - 4) * scale, 8 * scale, 8 * scale).data;
        let count = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 200) count += 1;
        return count / (data.length / 4);
      }, at);
      const search = async () => {
        for (let gap = 4; gap <= 24; gap += 2) if (await painted({ x: edge.x, y: edge.y + gap }) > 0.9) return gap;
        return null;
      };
      await expect.poll(search, `no point under the object at zoom ${zoom}`).not.toBeNull();
      const gap = (await search())!;
      await touch(page, [{ from: { x: edge.x, y: edge.y + gap }, to: await screenOf(page, note) }]);
      await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.type === "connector")).toBe(true);
    });

    test("an open menu survives other people's edits and a turned screen, and closes with its object", async ({ page }) => {
      const account = await register(page, "touch-selection");
      const id = await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Моя");
      const other = await seedNote(page, account.boardId, { x: 260, y: 200 }, undefined, "Чужая");
      await openBoard(page, account.slug, { lang: "ru" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
      await settle(page);
      const command = async (name: string, input: Record<string, unknown>) => {
        const response = await page.request.post(`/api/boards/${account.boardId}/commands`, {
          headers: { "Idempotency-Key": `touch-selection-${name}-${Date.now()}` }, data: { command: name, input },
        });
        expect(response.ok(), await response.text()).toBeTruthy();
      };
      await hold(page, await screenOf(page, id));
      await expect(menu(page)).toBeVisible();
      await menu(page).evaluate((node) => { (node as HTMLElement & { mark?: boolean }).mark = true; });
      const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-command")
        ?? document.activeElement?.getAttribute("aria-label"));
      const focus = await focused();
      await command("board.item.update", { id: other, patch: { x: 300 } });
      await expect.poll(async () => (await board(page)).widgets.find((widget) => widget.id === other)!.x).toBe(300);
      expect(await menu(page).evaluate((node) => (node as HTMLElement & { mark?: boolean }).mark)).toBe(true);
      expect(await focused()).toBe(focus);

      await page.setViewportSize({ width: screen.height, height: screen.width });
      await expect.poll(() => rowsOutOfReach(page)).toEqual([]);
      await expect(menu(page)).toBeVisible();
      await expect.poll(() => menu(page).evaluate((node) => {
        const box = node.getBoundingClientRect();
        return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      })).toBe(true);

      await command("board.item.delete", { id });
      await expect(menu(page)).toHaveCount(0);
      expect((await board(page)).widgets.map((widget) => widget.id)).toEqual([other]);
    });

    test("the board's own menu, a group and several objects under a finger", async ({ page }) => {
      const account = await register(page, "touch-selection");
      const first = await seedNote(page, account.boardId, { x: -40, y: -160 });
      const second = await seedNote(page, account.boardId, { x: 160, y: 120 });
      await openBoard(page, account.slug, { lang: "ru" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
      await settle(page);
      await hold(page, await bareCanvas(page, 40, 40));
      await expect(row(page, "paste")).toBeVisible();
      expect(await rowsOutOfReach(page)).toEqual([]);
      await page.keyboard.press("Escape");

      await hold(page, await screenOf(page, first));
      await row(page, "select.many").tap();
      await tap(page, await screenOf(page, second));
      await expect.poll(() => selected(page)).toEqual([first, second]);
      // A drag from a chosen object carries both; one from the board moves the board.
      const from = await screenOf(page, first);
      const start = await board(page);
      await touch(page, [{ from, to: { x: from.x + 30, y: from.y + 40 } }]);
      await expect.poll(async () => (await board(page)).widgets.every((widget, at) => widget.y > start.widgets[at]!.y)).toBe(true);
      expect((await board(page)).camera).toEqual(start.camera);
      const bare = await bareCanvas(page, 40, 40);
      await touch(page, [{ from: bare, to: { x: bare.x - 30, y: bare.y - 30 } }]);
      expect((await board(page)).camera).not.toEqual(start.camera);
      expect(await selected(page)).toEqual([first, second]);
      await page.getByRole("button", { name: "Готово", exact: true }).tap();

      await page.getByRole("button", { name: "Сгруппировать", exact: true }).tap();
      await tap(page, await bareCanvas(page, 30, 30));
      await expect.poll(() => selected(page)).toEqual([]);
      await settle(page);
      await tap(page, await screenOf(page, second));
      await expect.poll(async () => (await selected(page)).length).toBe(2);
      await expect(page.getByRole("button", { name: "Разгруппировать", exact: true })).toBeVisible();
      await more(page).tap();
      expect(await rows(menu(page))).toEqual(expect.arrayContaining(["copy", "lock", "delete"]));
      expect(await rowsOutOfReach(page)).toEqual([]);
    });
  });
}

test("a pen and a mouse beside a finger", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  const account = await register(page, "touch-selection");
  const id = await seedNote(page, account.boardId, { x: 0, y: 0 });
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await settle(page);
  const at = await screenOf(page, id);
  const before = await board(page);
  // Neither browser of the bench has a pen, so the page makes its events.
  await page.evaluate(async ({ x, y }) => {
    const target = document.elementFromPoint(x, y)!;
    const send = (type: string, dx: number) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 7, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true, composed: true,
      clientX: x + dx, clientY: y, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1,
    }));
    send("pointerdown", 0);
    await new Promise((resolve) => setTimeout(resolve, 700));
    send("pointermove", 60);
    send("pointerup", 60);
  }, at);
  await expect(menu(page)).toBeVisible();
  expect((await board(page)).widgets, "the pen that asked for the menu carries nothing").toEqual(before.widgets);
  const bare = await bareCanvas(page, 40, 40);
  await page.mouse.move(bare.x, bare.y);
  await page.mouse.down();
  await page.mouse.up();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => selected(page), "a mouse press past the menu goes on to the board").toEqual([]);
});
