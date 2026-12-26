import { expect, type Page } from "@playwright/test";
import { openBoard, register, seedNote } from "./helpers";
import { surfaceViolations } from "./invariants";
import { board, screenOf, test, zoomTo } from "./touch-helpers";

/**
 * The same layers under a mouse (ADR-366): a window of 800 px takes the narrow layout, a wide
 * one keeps its own, and in both the header menus open over the properties.
 */
for (const screen of [{ width: 800, height: 700 }, { width: 1440, height: 900 }]) {
  test(`a mouse finds the object, undo and the header menus beside the properties at ${screen.width} px`, async ({ page }) => {
    await page.setViewportSize(screen);
    const account = await register(page, "narrow-window");
    const id = await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Идея");
    const other = await seedNote(page, account.boardId, { x: 200, y: 0 }, undefined, "Другая");
    await openBoard(page, account.slug, { lang: "ru", template: "empty" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
    const made = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
      data: { objectIds: [id, other], votesPerSubject: 3, minutes: 10, anonymous: true },
    });
    expect(made.status(), await made.text()).toBe(201);
    await expect(page.locator(".vote-board-bar")).toBeVisible();
    await expect(page.locator(".workspace[data-edges]")).toHaveCount(screen.width <= 900 ? 1 : 0);
    await page.waitForTimeout(350);
    const point = await screenOf(page, id);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.waitForTimeout(350);
    for (const button of await page.locator(".canvas-hud button:enabled, .vote-board-bar").all()) await button.click({ trial: true });

    await page.keyboard.press("Alt+Enter");
    const panel = page.locator("aside.inspector");
    await expect(panel).toBeVisible();
    await page.waitForTimeout(350);
    const at = await screenOf(page, id);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, at)).toContain("layer");
    await page.locator(".tool-rail").getByRole("button", { name: "Выбор", exact: true }).click({ trial: true });
    const undo = page.locator(".tool-history-button").first();
    await panel.locator(".inspector-body button").nth(3).click();
    await undo.click();
    await expect(undo).toBeDisabled();
    if (screen.width <= 900) expect(await surfaceViolations(page, "properties", "aside.inspector")).toEqual([]);

    // By keyboard: the menu opens over the panel, Escape closes it and returns the focus.
    const trigger = page.locator(".account-button");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator(".topbar .rm-popover, .topbar .rm-menu").first();
    await expect(menu).toBeVisible();
    await page.waitForTimeout(250);
    expect(await menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [0.1, 0.5, 0.9].filter((part) => !element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * part))).length;
    }), "the menu lies over the panel").toBe(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(panel).toBeVisible();
  });
}

/** From 901 px the properties stand beside a canvas narrow enough for the sheet of a note. */
for (const screen of [{ width: 901, height: 700 }, { width: 960, height: 700 }, { width: 1024, height: 768 }]) {
  test(`the sheet of a note leaves the rail alone beside the properties at ${screen.width} px`, async ({ page }) => {
    await page.setViewportSize(screen);
    const account = await register(page, "sheet-beside");
    const id = await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Идея");
    await openBoard(page, account.slug, { lang: "ru", template: "empty" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
    const at = await screenOf(page, id);
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.keyboard.press("Alt+Enter");
    await expect(page.locator("aside.inspector")).toBeVisible();
    const sheet = page.locator(".sticker-sheet");
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(350);
    const [own, rail, panel] = await Promise.all([sheet, page.locator(".tool-rail-panel"), page.locator("aside.inspector")].map((part) => part.boundingBox()));
    expect(own!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);
    expect(own!.x + own!.width).toBeLessThanOrEqual(panel!.x + 1);
    const history = page.locator(".tool-history-button");
    for (const button of await history.all()) {
      expect(await button.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })).toBe(true);
    }
  });
}

/** Vote buttons whose centre is not theirs, and counters that are not on their own note. */
async function unusable(page: Page, ids: string[]) {
  return page.evaluate((wanted) => {
    const { camera, widgets } = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number };
      widgets: { id: string; x: number; y: number; width: number; height: number }[] } }).__remo;
    const canvas = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    const bad: string[] = [];
    for (const [at, id] of wanted.entries()) {
      const name = `Идея ${at + 1}`;
      const note = widgets.find((widget) => widget.id === id)!;
      const button = [...document.querySelectorAll(".vote-chip-button")].find((entry) => entry.getAttribute("aria-label")!.includes(name));
      if (!button) { bad.push(`${name}: no button`); continue; }
      const box = button.getBoundingClientRect();
      if (!button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) bad.push(`${name}: covered`);
      const left = canvas.left + canvas.width / 2 + (note.x - note.width / 2 - camera.x) * camera.zoom;
      const top = canvas.top + canvas.height / 2 + (note.y - note.height / 2 - camera.y) * camera.zoom;
      const chip = button.closest(".vote-chip")!.getBoundingClientRect();
      if (chip.left < left - 1 || chip.top < top - 1 || chip.right > left + note.width * camera.zoom + 1 || chip.bottom > top + note.height * camera.zoom + 1) bad.push(`${name}: outside`);
    }
    return { zoom: camera.zoom, bad: bad.map((text) => `${Math.round(camera.zoom * 100)} %, ${text}`) };
  }, ids);
}

for (const touch of [false, true]) {
  test.describe(touch ? "a finger" : "a mouse", () => {
    test.use({ hasTouch: touch, isMobile: touch });
    test(`every note of a pile can be voted for with ${touch ? "a finger" : "a mouse"} from 100 to 40 % (ADR-366 §5)`, async ({ page }) => {
      await page.setViewportSize(touch ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const account = await register(page, "pile");
      const ids: string[] = [];
      for (let at = 0; at < 5; at += 1) ids.push(await seedNote(page, account.boardId, { x: at * 40, y: at * 40 }, undefined, `Идея ${at + 1}`));
      await openBoard(page, account.slug, { lang: "ru", template: "empty" });
      await expect.poll(async () => (await board(page)).widgets.length).toBe(5);
      const made = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
        data: { objectIds: ids, votesPerSubject: 5, minutes: 10, anonymous: true },
      });
      expect(made.status(), await made.text()).toBe(201);
      await expect(page.locator(".vote-chip")).toHaveCount(5);
      const problems: string[] = [];
      const out = page.locator(".canvas-hud").getByRole("button", { name: "Отдалить" });
      const look = async () => {
        await page.waitForTimeout(350);
        const state = await unusable(page, ids);
        if (state.zoom <= 1.01 && state.zoom >= 0.4) problems.push(...state.bad);
        return state.zoom;
      };
      let zoom = await look();
      for (let step = 0; step < 12 && zoom > 0.6; step += 1) { await out.click(); zoom = await look(); }
      expect(problems).toEqual([]);

      // The lowest of the pile takes the vote and gives it back.
      const lowest = page.locator(".vote-chip-button").and(page.getByLabel(/Идея 1/)).first();
      await lowest.click();
      await expect(page.locator(".vote-chip.mine")).toHaveCount(1);
      await page.locator(".vote-chip.mine .minus").click();
      await expect(page.locator(".vote-chip.mine")).toHaveCount(0);
      for (let step = 0; step < 12 && zoom > 0.45; step += 1) { await out.click(); zoom = await look(); }
      expect(problems).toEqual([]);
    });
  });
}

test("a mouse votes by the number of a note too small for the + (ADR-366 §5)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const account = await register(page, "small-note");
  const ids: string[] = [];
  for (const at of [1, 2]) ids.push(await seedNote(page, account.boardId, { x: at * 200, y: 0 }, { width: 160, height: 160 }, `Идея ${at}`));
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
  const made = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ids, votesPerSubject: 1, minutes: 10, anonymous: true },
  });
  expect(made.status(), await made.text()).toBe(201);
  await expect(page.locator(".vote-chip")).toHaveCount(2);
  await zoomTo(page, ids[0]!, 0.2);
  const [first, second] = [1, 2].map((at) => page.locator(`.vote-chip-button[aria-label*="Идея ${at}"]`));
  await first!.click();
  await expect(page.locator(".vote-chip.mine")).toHaveCount(1);
  // The only vote is given: the other number says why it does not take one.
  await expect(second!).toHaveAttribute("aria-disabled", "true");
  await expect(second!).toHaveAttribute("title", "Свободных голосов не осталось");
  await second!.click({ force: true });
  await expect(page.locator(".vote-chip.mine")).toHaveCount(1);
  await first!.click();
  await expect(page.locator(".vote-chip.mine")).toHaveCount(0);

  // A drag from the number moves the note under it, as from anywhere else on the note.
  const from = await board(page);
  const box = (await first!.boundingBox())!;
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 22, box.y + 14, { steps: 4 });
  await page.mouse.move(box.x + 72, box.y + 62, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await board(page)).widgets.find((note) => note.id === ids[0])!.x).toBeGreaterThan(from.widgets.find((note) => note.id === ids[0])!.x + 150);
  await expect(page.locator(".vote-chip.mine")).toHaveCount(0);
});
