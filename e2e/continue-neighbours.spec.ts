import { expect, test, type Page } from "@playwright/test";
import { openBoard, register, seedObject, settleCamera } from "./helpers";
import { board, screenOf } from "./touch-helpers";

/** A mouse beside the round "+" and the connector points of an object (ADR-365, UX-020). */
const count = async (page: Page) => (await board(page)).widgets.length;
const selected = async (page: Page) => (await board(page)).selectedIds;
const lines = (page: Page) => page.evaluate(() =>
  (window as unknown as { __remo: { widgets: { type: string; start: string; end: string }[] } }).__remo.widgets
    .filter((entry) => entry.type === "connector").map(({ start, end }) => ({ start, end })));

async function pair(page: Page, type: string, gap: number, width = 200) {
  const account = await register(page, "neighbours");
  const size = { width: 200, height: 200 };
  const a = await seedObject(page, account.boardId, { type, x: 0, y: 0, ...size, content: "One" });
  const b = await seedObject(page, account.boardId, { type, x: 100 + gap + width / 2, y: 0, ...size, width, content: "Two" });
  await openBoard(page, account.slug, { lang: "en" });
  await expect.poll(() => count(page)).toBe(2);
  await page.getByRole("button", { name: /^Fit/ }).click();
  await settleCamera(page);
  const at = await screenOf(page, a);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => selected(page)).toEqual([a]);
  return { a, b };
}

const plus = (page: Page) => page.getByRole("button", { name: "Continue to the right" });
async function plusAt(page: Page) {
  const box = (await plus(page).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const type of ["shape", "sticky_note"]) {
  test(`the ring around the + leaves the neighbour of a ${type} to the mouse`, async ({ page }) => {
    const { a, b } = await pair(page, type, 1);
    const card = page.locator(".edge-continue-card");
    const at = await plusAt(page);
    const ring = { x: at.x + 9, y: at.y + 17 };

    await page.mouse.move(ring.x, ring.y, { steps: 4 });
    await page.waitForTimeout(400);
    await expect(card, "nothing opens over the neighbour").toHaveCount(0);
    await page.mouse.click(ring.x, ring.y);
    await expect.poll(() => selected(page)).toEqual([b]);
    expect(await count(page)).toBe(2);

    // Shift on the "+" itself adds what lies under it.
    const back = await screenOf(page, a);
    await page.mouse.click(back.x, back.y);
    await expect.poll(() => selected(page)).toEqual([a]);
    await page.keyboard.down("Shift");
    await page.mouse.click(at.x, at.y);
    await page.keyboard.up("Shift");
    await expect.poll(async () => (await selected(page)).sort()).toEqual([a, b].sort());
    expect(await count(page)).toBe(2);

    // A drag from the ring moves the neighbour.
    await page.keyboard.press("Escape");
    await expect.poll(() => selected(page)).toEqual([]);
    await page.mouse.click(back.x, back.y);
    await expect.poll(() => selected(page)).toEqual([a]);
    const before = (await board(page)).widgets.find((entry) => entry.id === b)!;
    await page.mouse.move(ring.x, ring.y);
    await page.mouse.down();
    await page.mouse.move(ring.x + 90, ring.y + 40, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await board(page)).widgets.find((entry) => entry.id === b)!.x).toBeGreaterThan(before.x + 10);
    expect(await count(page)).toBe(2);
  });
}

test("the + itself still answers over a neighbour, and its card waits for the mouse", async ({ page }) => {
  const { a, b } = await pair(page, "shape", 1, 500);
  const card = page.locator(".edge-continue-card");
  const at = await plusAt(page);
  // Across the "+" and on: no card stays behind.
  await page.mouse.move(at.x - 60, at.y);
  await page.mouse.move(at.x + 120, at.y, { steps: 6 });
  await page.waitForTimeout(500);
  await expect(card).toHaveCount(0);
  // Resting on it opens the card, and the way to the card does not close it.
  await page.mouse.move(at.x, at.y, { steps: 3 });
  const connect = card.getByRole("button", { name: "Connect", exact: true });
  await expect(connect).toBeVisible();
  const target = (await connect.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.waitForTimeout(500);
  await connect.click();
  await expect.poll(() => lines(page)).toEqual([{ start: a, end: b }]);
});

test("an armed tool draws where the + was", async ({ page }) => {
  await pair(page, "shape", 200);
  const at = await plusAt(page);
  await page.keyboard.press("r");
  await expect(plus(page)).toHaveCount(0);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 80, at.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => count(page)).toBe(3);
  expect(await lines(page)).toEqual([]);
});

for (const type of ["text"]) {
  test(`a click on a neighbour under the connector point of a ${type} selects it`, async ({ page }) => {
    const { a, b } = await pair(page, type, 0);
    const box = (await board(page)).widgets.find((entry) => entry.id === a)!;
    const { camera } = await board(page);
    const centre = await screenOf(page, a);
    // The point is 9 px outside the middle of the side.
    const port = { x: centre.x + (box.width / 2) * camera.zoom + 9, y: centre.y };
    for (const off of [0, 10]) {
      await page.mouse.click(centre.x, centre.y);
      await expect.poll(() => selected(page)).toEqual([a]);
      await page.mouse.click(port.x, port.y + off);
      await expect.poll(() => selected(page), `${off} px off the point`).toEqual([b]);
      expect(await count(page)).toBe(2);
      await page.waitForTimeout(400);
    }
    // The point still draws a line when it is pulled.
    await page.mouse.click(centre.x, centre.y);
    await expect.poll(() => selected(page)).toEqual([a]);
    await page.mouse.move(port.x, port.y);
    await page.mouse.down();
    await page.mouse.move(port.x + 60, port.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => lines(page)).toEqual([{ start: a, end: b }]);
  });
}
