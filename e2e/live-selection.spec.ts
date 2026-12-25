import { expect, test, type Browser, type Page } from "@playwright/test";
import { freshBoard, openBoard, register, seedNote, type Account } from "./helpers";
import { board, hold, screenOf } from "./touch-helpers";

/** A selection while other people edit, and the end of «Select several» (ADR-364 §4–§6, PKG-03). */

const selected = async (page: Page) => (await board(page)).selectedIds;
const menu = (page: Page) => page.locator(".context-menu").first();
const named = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });
const row = (page: Page, command: string) => page.locator(`.context-menu [data-command="${command}"]`);
const manyBar = (page: Page) => page.getByRole("toolbar", { name: "Выбор нескольких объектов" });

/** Three notes, and the person who chooses them. */
async function threeNotes(page: Page): Promise<{ account: Account; ids: [string, string, string] }> {
  const account = await register(page, "live");
  const at = async (x: number, y: number) => seedNote(page, account.boardId, { x, y });
  const ids: [string, string, string] = [await at(-40, -240), await at(-40, 20), await at(160, 280)];
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(3);
  await page.waitForTimeout(500);
  return { account, ids };
}

/** Another person, with the right to edit, in a browser of their own. */
async function neighbour(browser: Browser, owner: Page, account: Account): Promise<Page> {
  const context = await browser.newContext({
    baseURL: new URL(owner.url()).origin, viewport: { width: 1440, height: 900 }, locale: "ru-RU", hasTouch: false, isMobile: false,
  });
  const page = await context.newPage();
  const member = await register(page, "live-b");
  const invited = await owner.request.post(`/api/orgs/${account.orgId}/invitations`, { data: { email: member.email } });
  const token = new URL(((await invited.json()) as { url: string }).url).searchParams.get("invite");
  expect((await page.request.post("/api/invitations/accept", { data: { token } })).ok()).toBe(true);
  const { user } = (await (await page.request.get("/api/auth/me")).json()) as { user: { id: string } };
  const granted = await owner.request.post(`/api/boards/${account.boardId}/grants`, {
    data: { subjectType: "user", subjectId: user.id, role: "editor" },
  });
  expect(granted.ok(), await granted.text()).toBe(true);
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(3);
  await page.waitForTimeout(500);
  return page;
}

/** The neighbour deletes a note the way people do: a click, Delete, and the question. */
async function removes(other: Page, watcher: Page, id: string) {
  const at = await screenOf(other, id);
  await other.mouse.click(at.x, at.y);
  await expect.poll(() => selected(other)).toEqual([id]);
  await other.keyboard.press("Delete");
  await other.getByRole("alertdialog").or(other.getByRole("dialog")).getByRole("button", { name: /^Удалить/ }).click();
  await expect.poll(async () => (await board(watcher)).widgets.some((widget) => widget.id === id)).toBe(false);
}

test("the menu is about the objects that are left when a neighbour deletes a chosen one", async ({ page, browser }) => {
  const { account, ids: [first, second, third] } = await threeNotes(page);
  const other = await neighbour(browser, page, account);
  const at = await screenOf(page, first);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.down("Shift");
  for (const id of [second, third]) {
    const point = await screenOf(page, id);
    await page.mouse.click(point.x, point.y);
  }
  await page.keyboard.up("Shift");
  await expect.poll(() => selected(page)).toEqual([first, second, third]);

  await removes(other, page, third);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(named(page, "2 объекта")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  expect(await selected(page)).toEqual([first, second]);
  await page.keyboard.press("Shift+F10");
  await expect(named(page, "2 объекта")).toBeVisible();

  // The menu is open: it goes on about the object that is left, then has nothing to be about.
  await removes(other, page, second);
  await expect(named(page, "Стикер")).toBeVisible();
  await expect(row(page, "editText")).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".context-menu")))).toBe(true);
  await removes(other, page, first);
  await expect(menu(page)).toHaveCount(0);
  await other.context().close();
});

/** Delete is asked for, and nothing goes before the answer. */
async function asksFirst(page: Page, id: string, way: string) {
  const cancel = page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: /^Cancel/ });
  await expect(cancel, way).toBeVisible();
  expect((await board(page)).widgets.some((widget) => widget.id === id), way).toBe(true);
  await cancel.click();
  await expect(cancel).toHaveCount(0);
}

const firstCard = (page: Page) => page.evaluate(() => {
  const { layouts, camera } = (window as unknown as { __remo: {
    layouts: { placements: { cardId: string; x: number; y: number }[] }[]; camera: { x: number; y: number; zoom: number } } }).__remo;
  const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
  const { cardId, x, y } = layouts[0]!.placements[0]!;
  return { id: cardId, x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom, y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom };
});

test("deleting a kanban card asks first, by the key and by the right button", async ({ page }) => {
  await freshBoard(page, "live");
  const card = await firstCard(page);
  await page.mouse.click(card.x, card.y);
  await expect.poll(() => selected(page)).toEqual([card.id]);
  await page.keyboard.press("Delete");
  await asksFirst(page, card.id, "the key");
  await page.mouse.click(card.x, card.y, { button: "right" });
  await row(page, "delete").click();
  await asksFirst(page, card.id, "the right button");
});

test.describe("under a finger", () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: { width: 820, height: 1180 } });
  const tap = async (page: Page, id: string) => {
    const at = await screenOf(page, id);
    await page.touchscreen.tap(at.x, at.y);
  };
  const startWith = async (page: Page, id: string) => {
    await hold(page, await screenOf(page, id));
    await row(page, "select.many").tap();
    await expect(manyBar(page)).toBeVisible();
  };

  test("«Select several» counts only what is in the room, and ends with the last of it", async ({ page, browser }) => {
    const { account, ids: [first, second] } = await threeNotes(page);
    const other = await neighbour(browser, page, account);
    await startWith(page, first);
    await tap(page, second);
    await expect(manyBar(page)).toContainText("2 объекта");
    await removes(other, page, second);
    await expect(manyBar(page)).toContainText("1 объект");
    await removes(other, page, first);
    await expect(manyBar(page)).toHaveCount(0);
    await other.context().close();
  });

  test("a long touch in «Select several» adds the object and opens the menu of them all", async ({ page }) => {
    const { ids: [first, second, third] } = await threeNotes(page);
    await startWith(page, first);
    await tap(page, second);
    await expect.poll(() => selected(page)).toEqual([first, second]);
    await hold(page, await screenOf(page, third));
    await expect(named(page, "3 объекта")).toBeVisible();
    expect(await selected(page)).toEqual([first, second, third]);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await expect(manyBar(page)).toContainText("3 объекта");
    // The menu of a chosen object takes nothing out.
    await hold(page, await screenOf(page, first));
    await expect(named(page, "3 объекта")).toBeVisible();
  });

  test("the menu of a long touch on locked objects writes nothing, and still gathers and ungroups", async ({ page }) => {
    const { account, ids: [first, second, third] } = await threeNotes(page);
    for (const id of [first, second]) {
      const locked = await page.request.post(`/api/boards/${account.boardId}/commands`, {
        headers: { "Idempotency-Key": `live-lock-${id}` },
        data: { command: "board.item.update", input: { id, patch: { locked: true } } },
      });
      expect(locked.ok(), await locked.text()).toBeTruthy();
    }
    await page.waitForTimeout(500);
    const why = page.locator(".context-menu-note");
    // «Текст ›» holds «Очистить содержимое»; with nothing to offer it does not open.
    const text = menu(page).getByRole("menuitem", { name: "Текст", exact: true });
    await hold(page, await screenOf(page, first));
    await expect(why).toHaveText("Заблокировано — сначала разблокируйте");
    await expect(text).toHaveAttribute("aria-disabled", "true");
    await row(page, "select.many").tap();
    await tap(page, second);
    await expect(manyBar(page)).toContainText("2 объекта");

    // A free object among them brings the writing rows back (ADR-040).
    await tap(page, third);
    await hold(page, await screenOf(page, first));
    await expect(named(page, "3 объекта")).toBeVisible();
    await expect(why).toHaveCount(0);
    await expect(text).not.toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await tap(page, third);
    await expect(manyBar(page)).toContainText("2 объекта");
    await manyBar(page).getByRole("button", { name: "Готово" }).tap();

    // Grouping is not content: a locked group comes apart (ADR-367 §4).
    await page.getByRole("button", { name: "Сгруппировать", exact: true }).tap();
    await expect(page.getByRole("button", { name: "Разгруппировать", exact: true })).toBeVisible();
    await hold(page, await screenOf(page, first));
    await expect(text).toHaveAttribute("aria-disabled", "true");
    await menu(page).getByRole("menuitem", { name: "Группа", exact: true }).tap();
    await row(page, "ungroup").or(page.locator('[data-command="ungroup"]')).first().tap();
    await expect(page.getByRole("button", { name: "Сгруппировать", exact: true })).toBeVisible();
  });

  test("deleting a kanban card from «⋯» asks first too", async ({ page }) => {
    await freshBoard(page, "live");
    const card = await firstCard(page);
    await page.touchscreen.tap(card.x, card.y);
    await expect.poll(() => selected(page)).toEqual([card.id]);
    await page.locator("[data-object-menu]").tap();
    await row(page, "delete").tap();
    await asksFirst(page, card.id, "the button");
  });

  for (const tool of ["Стикер", "Фигура", "Текст", "Связь", "Фрейм"]) {
    test(`the tool «${tool}» ends «Select several»`, async ({ page }) => {
      const { ids: [first, second] } = await threeNotes(page);
      await startWith(page, first);
      if (tool === "Связь") await tap(page, second);
      await page.locator(".tool-rail").getByRole("button", { name: tool }).first().tap();
      await expect(manyBar(page)).toHaveCount(0);
      if (tool === "Связь") await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.type === "connector")).toBe(true);
      if (tool === "Фрейм") await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.type === "frame")).toBe(true);
    });
  }

  test("a template ends «Select several» and keeps what was chosen", async ({ page }) => {
    const { ids: [first] } = await threeNotes(page);
    await startWith(page, first);
    await page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true }).tap();
    await page.getByRole("menuitem", { name: /^Шаблоны/ }).tap();
    await page.locator(".topbar-template").nth(1).tap();
    await expect.poll(async () => (await board(page)).widgets.length).toBeGreaterThan(3);
    await expect(manyBar(page)).toHaveCount(0);
    expect(await selected(page)).toEqual([first]);
  });
});
