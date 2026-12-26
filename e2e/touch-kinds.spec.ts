import { expect, test, type Page } from "@playwright/test";
import { enableLink, freshBoard, openFacilitation, seedObject } from "./helpers";
import { bareCanvas, board, hold, rowsOutOfReach, screenOf, touch, type Point } from "./touch-helpers";

/** The rarer kinds have the same way into their menu under a finger (ADR-364, PKG-03). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const menu = (page: Page) => page.locator(".context-menu").first();
const commands = (page: Page) => menu(page).locator('[role^="menuitem"]')
  .evaluateAll((items) => items.map((item) => item.getAttribute("data-command") ?? item.textContent));

/** `⋯` and a long touch give the object one menu. */
async function expectOneMenu(page: Page, id: string, at: Point, label: string) {
  await expect.poll(async () => (await board(page)).selectedIds, label).toEqual([id]);
  await page.locator("[data-object-menu]").tap();
  await expect(menu(page), label).toBeVisible();
  const list = await commands(page);
  expect(list, label).toEqual(expect.arrayContaining(["copy", "lock", "properties", "delete"]));
  expect(await rowsOutOfReach(page), label).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await hold(page, at);
  await expect(menu(page), label).toBeVisible();
  expect(await commands(page), label).toEqual(list);
  // The keyboard of a tablet still reaches the menu after the finger is lifted.
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
}

for (const screen of [{ width: 820, height: 1180 }, { width: 390, height: 844 }]) {
  test.describe(`${screen.width}×${screen.height}`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(screen));

    test("a picture and the timer (UX-125)", async ({ page }) => {
      await freshBoard(page, "touch-kinds", { template: "empty" });
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Image" }).tap();
      await (await chooser).setFiles([{ name: "dot.png", mimeType: "image/png", buffer: PIXEL }]);
      const kinds = async () => (await board(page)).widgets.map((widget) => widget.type);
      await expect.poll(kinds, { timeout: 20_000 }).toEqual(["image"]);
      await openFacilitation(page);
      await page.getByRole("menuitem", { name: /Timer/ }).tap();
      await page.getByRole("button", { name: "5 min", exact: true }).tap();
      await expect.poll(async () => (await kinds()).includes("timer")).toBe(true);
      await page.keyboard.press("Escape");
      // Both land in the middle of the screen: a finger takes the timer off the picture.
      await page.waitForTimeout(500);
      const timer = (await board(page)).widgets.find((widget) => widget.type === "timer")!;
      const from = await screenOf(page, timer.id);
      await touch(page, [{ from, to: { x: from.x, y: from.y - 190 } }]);
      for (const widget of (await board(page)).widgets) {
        await page.waitForTimeout(500);
        const at = await screenOf(page, widget.id);
        await page.touchscreen.tap(at.x, at.y);
        await expectOneMenu(page, widget.id, at, widget.type);
      }
    });

    test("a lane's title opens the lane's menu (UX-125)", async ({ page }) => {
      await freshBoard(page, "touch-kinds");
      await page.waitForTimeout(500);
      // On a phone the lanes' titles start under the tool rail: a finger moves the board aside.
      const free = await bareCanvas(page, 30, 30);
      const aside = { x: screen.width - 20, y: free.y };
      await touch(page, [{ from: { x: Math.min(free.x, aside.x - 200), y: free.y }, to: aside }]);
      const at = await page.evaluate(() => {
        const remo = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number }; layouts: {
          left: number; laneStrip: number; lanes: { top: number; height: number }[] }[] } }).__remo;
        const overlay = document.querySelector(".layer.overlay")!;
        const box = overlay.getBoundingClientRect();
        const kanban = remo.layouts[0]!;
        for (const lane of kanban.lanes) for (const across of [0.5, 0.8, 0.2]) for (const down of [0.5, 0.2, 0.8]) {
          const x = box.left + box.width / 2 + (kanban.left + kanban.laneStrip * across - remo.camera.x) * remo.camera.zoom;
          const y = box.top + box.height / 2 + (lane.top + lane.height * down - remo.camera.y) * remo.camera.zoom;
          if (document.elementFromPoint(x, y) === overlay) return { x, y };
        }
        return null;
      });
      expect(at, "a lane's title is in sight").not.toBeNull();
      await hold(page, at!);
      await expect(menu(page)).toBeVisible();
      const list = await commands(page);
      expect(list.some((id) => /delete/i.test(id ?? "")), JSON.stringify(list)).toBe(true);
      expect(await rowsOutOfReach(page)).toEqual([]);
    });

    test("a chosen cell of a locked table, and a reader's, give the table's menu (UX-125, UX-147)", async ({ page }) => {
      const account = await freshBoard(page, "touch-kinds", { template: "empty" });
      const id = await seedObject(page, account.boardId, { type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Table" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
      await page.waitForTimeout(500);
      const middle = await screenOf(page, id);
      await hold(page, middle);
      await page.getByRole("menuitem", { name: "Section", exact: true }).tap();
      await page.locator('[data-command="frame.toTable"]').tap();
      const apply = page.locator(".section-layout-card").getByRole("button", { name: "Apply", exact: true });
      await apply.or(page.locator(".table-headers")).first().waitFor();
      if (await apply.isVisible()) await apply.tap();
      await expect(page.locator(".table-headers")).toBeVisible();
      const locked = await page.request.post(`/api/boards/${account.boardId}/commands`, {
        headers: { "Idempotency-Key": `touch-kinds-lock-${Date.now()}` },
        data: { command: "board.item.update", input: { id, patch: { locked: true } } },
      });
      expect(locked.ok(), await locked.text()).toBeTruthy();

      const tableMenu = async (view: Page) => {
        await view.waitForTimeout(500);
        const { camera, widgets } = await board(view);
        const table = widgets.find((widget) => widget.id === id)!;
        const centre = await screenOf(view, id);
        // The lower right part of the table: no title, header or tool rail stands there.
        const cell = { x: centre.x + table.width * 0.12 * camera.zoom, y: centre.y + table.height * 0.25 * camera.zoom };
        await view.touchscreen.tap(cell.x, cell.y);
        await view.waitForTimeout(500);
        await view.touchscreen.tap(cell.x, cell.y);
        await view.waitForTimeout(500);
        await hold(view, cell);
        await expect(menu(view).locator('[data-command="properties"]')).toBeVisible();
        expect((await commands(view)).filter((command) => command?.startsWith("table."))).toEqual([]);
        await view.keyboard.press("Escape");
        await expect(menu(view)).toHaveCount(0);
        await view.keyboard.press("Shift+F10");
        await expect(menu(view).locator('[data-command="properties"]')).toBeVisible();
      };
      await tableMenu(page);

      await enableLink(page, account.boardId);
      const context = await page.context().browser()!.newContext({
        hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: screen, locale: "en-US", baseURL: new URL(page.url()).origin,
      });
      const guest = await context.newPage();
      await guest.goto(`/r/${account.slug}?lang=en`);
      const name = guest.getByRole("dialog").getByRole("textbox");
      await name.fill("Guest");
      await name.press("Enter");
      await expect(guest.getByRole("dialog")).toHaveCount(0);
      await tableMenu(guest);
      await context.close();
    });
  });
}
