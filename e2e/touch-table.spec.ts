import { expect, test, type Page } from "@playwright/test";
import { layoutTable, type Widget } from "@remo/model";
import { openBoard, register } from "./helpers";
import { board, screenOf, touch, zoomTo } from "./touch-helpers";

/** Table boundaries and the merge bar under a finger (ADR-365, UX-150, UX-151). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 712, height: 1138 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];

type Layout = { columns: { size?: number }[]; rows: { size?: number }[]; spans?: unknown[] };
const layout = (page: Page, id: string) => page.evaluate((wanted) =>
  (window as unknown as { __remo: { widgets: { id: string; layout: Layout }[] } }).__remo.widgets
    .find((entry) => entry.id === wanted)!.layout, id);

async function table(page: Page, screen: { width: number; height: number }, merged: boolean) {
  await page.setViewportSize({ width: 820, height: 1180 });
  const account = await register(page, "touch-table");
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  await page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true }).tap();
  await page.getByRole("menuitem", { name: "Таблица", exact: true }).tap();
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  const id = (await board(page)).widgets[0]!.id;
  const reopen = async () => {
    await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    await openBoard(page, account.slug, { lang: "ru" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
    await page.waitForTimeout(400);
  };
  await reopen();
  if (merged) {
    // Merging takes Shift: a finger has its own way in another package.
    const cells = await firstRow(page, id);
    await page.mouse.click(cells[0]!.x, cells[0]!.y);
    await page.waitForTimeout(600); // The first click takes the table, the next one a cell.
    await page.mouse.click(cells[0]!.x, cells[0]!.y);
    await page.keyboard.down("Shift");
    await page.mouse.click(cells[1]!.x, cells[1]!.y);
    await page.keyboard.up("Shift");
    await page.locator(".table-range-bar").getByRole("button", { name: "Объединить", exact: true }).click();
    await expect.poll(async () => (await layout(page, id)).spans?.length).toBe(1);
  }
  await page.setViewportSize(screen);
  await reopen();
  // The row headers stand on the left, where the tool rail is.
  const { camera } = await board(page);
  await zoomTo(page, id, camera.zoom * (Math.min(screen.width, screen.height) < 500 ? 0.55 : 0.65));
  return id;
}

/** The middle of the first row's first two cells on the screen. */
async function firstRow(page: Page, id: string) {
  const { widgets, camera } = await page.evaluate(() => (window as unknown as {
    __remo: { widgets: Widget[]; camera: { x: number; y: number; zoom: number } };
  }).__remo);
  const frame = widgets.find((entry) => entry.id === id)!;
  const grid = layoutTable(frame, widgets)!;
  const at = await screenOf(page, id);
  const y = at.y + (grid.rows[0]!.y + grid.rows[0]!.height / 2 - frame.y) * camera.zoom;
  return grid.columns.slice(0, 2).map((column) => ({ x: at.x + (column.x + column.width / 2 - frame.x) * camera.zoom, y }));
}

for (const screen of SCREENS) {
  const name = `${screen.width}×${screen.height}`;

  test(`a boundary is taken from beside it at ${name} (UX-150)`, async ({ page }) => {
    const id = await table(page, screen, false);
    const at = await screenOf(page, id);
    await page.touchscreen.tap(at.x + 10, at.y + 10);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    for (const kind of ["column", "row"] as const) {
      const box = (await page.locator(`.table-resize.is-${kind}`).first().boundingBox())!;
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      for (const off of [0, 10, -10]) {
        const edge = async () => {
          const now = (await page.locator(`.table-resize.is-${kind}`).first().boundingBox())!;
          return kind === "column" ? now.x : now.y;
        };
        const before = await edge();
        const from = kind === "column" ? { x: middle.x + off, y: middle.y } : { x: middle.x, y: middle.y + off };
        const by = off < 0 ? -20 : 20;
        await touch(page, [{ from, to: kind === "column" ? { x: from.x + by, y: from.y } : { x: from.x, y: from.y + by } }]);
        await expect.poll(async () => Math.sign(Math.round((await edge()) - before)), `${kind}, ${off} px off`).toBe(Math.sign(by));
        const next = (await page.locator(`.table-resize.is-${kind}`).first().boundingBox())!;
        middle.x = next.x + next.width / 2;
        middle.y = next.y + next.height / 2;
      }
    }
    // A tap in the same zone is still for the header.
    const box = (await page.locator(".table-resize.is-column").first().boundingBox())!;
    const before = await layout(page, id);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(box.x + box.width / 2 - 10, box.y + box.height / 2);
    await expect(page.locator(".table-header.is-selected")).toHaveCount(1);
    expect(await layout(page, id)).toEqual(before);
  });

  test(`Split answers in its middle at ${name} (UX-151)`, async ({ page }) => {
    const id = await table(page, screen, true);
    const cell = (await firstRow(page, id))[0]!;
    await page.touchscreen.tap(cell.x, cell.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.waitForTimeout(600);
    await page.touchscreen.tap(cell.x, cell.y);
    const split = page.locator(".table-range-bar").getByRole("button", { name: "Разъединить", exact: true });
    await expect(split).toBeVisible();
    const box = (await split.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await layout(page, id)).spans ?? []).toEqual([]);
  });
}
