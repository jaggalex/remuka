import { expect, test, type Locator, type Page } from "@playwright/test";
import { enableLink, openBoard, register, seedConnector, seedNote, seedObject } from "./helpers";
import { bareCanvas, board, eachCase, hold, rested, rowsOutOfReach, screenOf, type Point } from "./touch-helpers";

/** The way into an object's menu, and choosing objects, under a finger (ADR-364, PKG-03). */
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

interface Room { slug: string; boardId: string }
interface Seeded { id: string; at?: Point }
type Seed = (page: Page, boardId: string) => Promise<Seeded>;

const update = async (page: Page, boardId: string, id: string, patch: Record<string, unknown>) => {
  const response = await page.request.post(`/api/boards/${boardId}/commands`, {
    headers: { "Idempotency-Key": `touch-menus-${id}-${Date.now()}` },
    data: { command: "board.item.update", input: { id, patch } },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
};

const note: Seed = async (page, boardId) => ({ id: await seedNote(page, boardId, { x: 0, y: 0 }, undefined, "Повестка") });
const shape: Seed = async (page, boardId) => ({
  id: await seedObject(page, boardId, { type: "shape", x: 0, y: 0, width: 200, height: 160 }),
});
const text: Seed = async (page, boardId) => ({
  id: await seedObject(page, boardId, { type: "text", x: 0, y: 0, width: 240, height: 60, content: "Повестка" }),
});
const line: Seed = async (page, boardId) => {
  const from = await seedNote(page, boardId, { x: -240, y: 0 });
  const to = await seedNote(page, boardId, { x: 240, y: 0 });
  return { id: await seedConnector(page, boardId, from, to), at: { x: 0, y: 0 } };
};
const frame: Seed = async (page, boardId) => ({
  id: await seedObject(page, boardId, { type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Раздел" }),
});
const locked = (seed: Seed): Seed => async (page, boardId) => {
  const seeded = await seed(page, boardId);
  await update(page, boardId, seeded.id, { locked: true });
  return seeded;
};

/** Each kind of object, and the name its menu has. */
const KINDS: [string, Seed, string][] = [
  ["стикер", note, "Стикер"],
  ["фигура", shape, "Фигура"],
  ["текст", text, "Текст"],
  ["связь", line, "Связь"],
  ["фрейм", frame, "Фрейм"],
  ["заблокированный стикер", locked(note), "Стикер"],
];

async function room(page: Page, seed: Seed): Promise<Room & Seeded> {
  const account = await register(page, "touch-menus");
  const seeded = await seed(page, account.boardId);
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.id === seeded.id)).toBe(true);
  await page.waitForTimeout(400);
  return { slug: account.slug, boardId: account.boardId, ...seeded };
}

/** A guest with a read-only link to the room. */
async function reader(page: Page, target: Room): Promise<Page> {
  await enableLink(page, target.boardId);
  const context = await page.context().browser()!.newContext({
    hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: page.viewportSize(), locale: "ru-RU",
    baseURL: new URL(page.url()).origin,
  });
  const guest = await context.newPage();
  await guest.goto(`/r/${target.slug}?lang=ru`);
  const sheet = guest.getByRole("dialog", { name: "Как вас подписать?" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("textbox").fill("Гость");
  await sheet.getByRole("textbox").press("Enter");
  await expect(sheet).toHaveCount(0);
  await guest.waitForTimeout(400);
  return guest;
}

/** The screen point under a point of the board. */
const onScreen = (page: Page, at: Point): Promise<Point> =>
  page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: { camera: Point & { zoom: number } } }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom, y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom };
  }, at);

/** A small free place: phones have no wide one between the frames. */
const pastObjects = (page: Page) => bareCanvas(page, 30, 30);

const tap = (page: Page, at: Point) => page.touchscreen.tap(at.x, at.y);
const selected = async (page: Page) => (await board(page)).selectedIds;
const more = (page: Page) => page.locator("[data-object-menu]");
const objectMenu = (page: Page, name: string) => page.locator(".context-menu").and(page.getByRole("menu", { name, exact: true }));

/** Where a finger can take the object: its middle, unless something of the interface covers it. */
const grip = async (page: Page, target: Seeded) => target.at ? onScreen(page, target.at) : screenOf(page, target.id);

/** The whole control is on the screen and nothing lies over it. */
async function expectReachable(page: Page, control: Locator) {
  await expect(control).toHaveCount(1);
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && element.contains(hit));
  })).toBe(true);
}

const rows = (menu: Locator) =>
  menu.locator('[role^="menuitem"]').evaluateAll((items) => items.map((item) => item.getAttribute("data-command") ?? item.textContent));

/** `⋯` opens the menu, a tap past it closes it and nothing else happens. */
async function expectMenuFromMore(page: Page, title: string): Promise<(string | null)[]> {
  await expectReachable(page, more(page));
  await more(page).tap();
  const menu = objectMenu(page, title);
  await expect(menu).toBeVisible();
  expect(await rowsOutOfReach(page)).toEqual([]);
  const list = await rows(menu);
  const before = await board(page);
  await tap(page, await pastMenus(page));
  await expect(menu).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(await board(page), "the tap that closes the menu does nothing else").toEqual(before);
  return list;
}

/** A point of the canvas that no menu covers. */
const pastMenus = (page: Page): Promise<Point> =>
  page.evaluate(() => {
    const overlay = document.querySelector(".layer.overlay")!;
    for (let y = 90; y < innerHeight - 10; y += 12) {
      for (let x = innerWidth - 12; x > 60; x -= 12) {
        if (document.elementFromPoint(x, y) === overlay) return { x, y };
      }
    }
    throw new Error("no canvas past the menu");
  });

for (const screen of SCREENS) {
  const size = `${screen.width}×${screen.height}`;
  test.describe(size, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(screen));

    test("every kind of object: «⋯» and a long touch open one menu (UX-125)", async ({ page }) => {
      await eachCase(page, { tag: "touch-menus" }, KINDS, ([kind]) => `${kind}, ${size}`, async ([, seed, title], boardId) => {
        const target = await seed(page, boardId);
        await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.id === target.id)).toBe(true);
        await page.locator(".canvas-hud").getByRole("button", { name: "Вписать", exact: true }).tap();
        await rested(page);
        const at = await grip(page, target);
        await tap(page, at);
        await expect.poll(() => selected(page)).toEqual([target.id]);
        const list = await expectMenuFromMore(page, title);
        expect(list).toEqual(expect.arrayContaining(["copy", "copyLink", "properties"]));

        // From nothing selected: the long touch selects what it opened the menu of.
        await page.keyboard.press("Escape");
        const before = await board(page);
        await hold(page, await grip(page, target));
        const menu = objectMenu(page, title);
        await expect(menu).toBeVisible();
        expect(await rows(menu)).toEqual(list);
        expect((await board(page)).selectedIds).toEqual([target.id]);
        expect((await board(page)).widgets).toEqual(before.widgets);
        await page.waitForTimeout(400);
        await expect(menu, "lifting the finger leaves the menu open").toBeVisible();
      });
    });

    test("a reader has the menu and the other side of a sticker (UX-147)", async ({ page }) => {
      const target = await room(page, async (owner, boardId) => ({
        id: await seedObject(owner, boardId, {
          type: "sticky_note", x: 0, y: 0, width: 160, height: 180, content: "Вопрос", back: "Ответ",
        }),
      }));
      const guest = await reader(page, target);
      const at = await screenOf(guest, target.id);
      await tap(guest, at);
      await expect.poll(() => selected(guest)).toEqual([target.id]);
      const list = await expectMenuFromMore(guest, "Стикер");
      expect(list).toEqual(expect.arrayContaining(["copy", "copyLink", "properties", "sticky.peek"]));
      for (const write of ["cut", "duplicate", "delete", "lock", "editText", "select.many"]) expect(list).not.toContain(write);

      const peek = () => guest.evaluate(() =>
        (window as unknown as { __remo: { peek: { side: string } | null } }).__remo.peek?.side ?? null);
      const flip = guest.getByRole("button", { name: "Перевернуть для себя", exact: true });
      await expectReachable(guest, flip);
      await flip.tap();
      await expect.poll(peek).toBe("back");
      await flip.tap();
      await expect.poll(peek).toBeNull();
      await guest.context().close();
    });

    test("two frames are chosen one by one (UX-126)", async ({ page }) => {
      let second = "";
      const target = await room(page, async (owner, boardId) => {
        const first = await seedObject(owner, boardId, { type: "frame", x: -200, y: -260, width: 480, height: 360, title: "Первый" });
        second = await seedObject(owner, boardId, { type: "frame", x: 200, y: 260, width: 480, height: 360, title: "Второй" });
        return { id: first };
      });
      await tap(page, await screenOf(page, target.id));
      await expect.poll(() => selected(page)).toEqual([target.id]);
      await more(page).tap();
      await page.getByRole("menuitem", { name: "Выбрать несколько", exact: true }).tap();
      const bar = page.getByRole("toolbar", { name: "Выбор нескольких объектов" });
      await expect(bar).toBeVisible();
      await expect(more(page)).toHaveCount(0);
      const other = await screenOf(page, second);
      await tap(page, other);
      await expect.poll(() => selected(page)).toEqual([target.id, second]);
      await expect(bar).toContainText("2 объекта");
      await page.waitForTimeout(500);
      await tap(page, other);
      await expect.poll(() => selected(page)).toEqual([target.id]);
      await page.waitForTimeout(500);
      await tap(page, other);
      await expect.poll(() => selected(page)).toEqual([target.id, second]);
      const done = bar.getByRole("button", { name: "Готово", exact: true });
      await expectReachable(page, done);
      await done.tap();
      await expect(bar).toHaveCount(0);
      expect(await selected(page)).toEqual([target.id, second]);
      await expectReachable(page, more(page));
      await page.waitForTimeout(500);
      await tap(page, await pastObjects(page));
      await expect.poll(() => selected(page)).toEqual([]);
      await page.waitForTimeout(500);
      await tap(page, other);
      await expect.poll(() => selected(page), "a tap chooses one object again").toEqual([second]);
    });

    test("the sticker keeps every control of its bar (UX-144)", async ({ page }) => {
      const target = await room(page, note);
      await tap(page, await screenOf(page, target.id));
      for (const name of [/^Цвет стикера|^Цвет листа|^Фон/, /^Размер текста/, /^Жирный/, /^Чек-лист/, /^Соединить/, "Добавить оборот", "Ещё действия"]) {
        await expectReachable(page, page.getByRole("button", { name }));
      }
    });
  });
}
