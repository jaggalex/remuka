import { expect, test, type Page } from "@playwright/test";
import {
  closeDeckPanel,
  freshBoard,
  openDeckPanel,
  seedConnector,
  seedNote,
  seedObject,
  settleCamera,
} from "./helpers";

const INTERNAL_ID = /\b[a-z]+_[a-z0-9]{8,}\b/;
const LONG_NAME = "Очень_длинное_имя_без_пробелов_которое_не_помещается_в_строку_панели_показа";

const selectedIds = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds);

/** Click a world point through the same projection the canvas uses. */
async function clickWorld(page: Page, point: { x: number; y: number }): Promise<void> {
  const screen = await page.evaluate((world) => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (world.x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (world.y - probe.camera.y) * probe.camera.zoom,
    };
  }, point);
  await page.mouse.click(screen.x, screen.y);
}

async function widgetCentre(page: Page, id: string): Promise<{ x: number; y: number }> {
  return page.evaluate((widgetId) => {
    const probe = (window as unknown as {
      __remo: { widgets: Array<{ id: string; x: number; y: number }> };
    }).__remo;
    const widget = probe.widgets.find((entry) => entry.id === widgetId);
    if (!widget) throw new Error("no widget");
    return { x: widget.x, y: widget.y };
  }, id);
}

/** A connector is hit in the gap between the two objects it joins. */
async function selectConnector(page: Page, from: string, to: string): Promise<void> {
  await settleCamera(page);
  const a = await widgetCentre(page, from);
  const b = await widgetCentre(page, to);
  await clickWorld(page, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
}

/**
 * The deck panel lists people's words, never internal ids, and a long unbreakable name
 * does not widen the panel: real rooms have unnamed frames, arrows and long names.
 *
 * The panel replaced the old Show tab (ADR-337): a frame is a slide from the start, any
 * other object joins through a selection, and a connector is never a slide candidate.
 */
for (const width of [1440, 390]) {
  test(`the deck panel names objects for people and fits long names at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const account = await freshBoard(page, `present-names-${width}`, { template: "empty" });
    const frameId = await seedObject(page, account.boardId, {
      type: "frame",
      x: 0,
      y: 0,
      width: 600,
      height: 400,
    });
    const a = await seedNote(page, account.boardId, { x: 700, y: 0 }, undefined, "Цель");
    const b = await seedObject(page, account.boardId, {
      type: "sticky_note",
      x: 900,
      y: 0,
      width: 160,
      height: 180,
      name: LONG_NAME,
    });
    const connector = await seedConnector(page, account.boardId, a, b);
    await page.waitForFunction(
      (ids) =>
        ids.every((id) =>
          Boolean(
            (window as unknown as { __remo?: { widgets?: Array<{ id: string }> } }).__remo?.widgets?.some(
              (widget) => widget.id === id,
            ),
          ),
        ),
      [frameId, a, b, connector],
    );

    // Fit every seeded object once; the panel does not move the camera afterwards.
    await page.getByRole("button", { name: "Fit", exact: true }).click();
    await settleCamera(page);
    // The frame is a slide from the start, named for people.
    await openDeckPanel(page);
    const panel = page.locator(".deck-panel");
    const cards = panel.locator(".deck-list .deck-card");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Frame without a name");
    await closeDeckPanel(page);

    // A connector can be selected on the canvas but is not something to show by itself:
    // the footer says there is nothing addable and the order keeps its one slide.
    await selectConnector(page, a, b);
    await expect.poll(() => selectedIds(page)).toEqual([connector]);
    await openDeckPanel(page);
    const blocked = page.locator(".deck-foot").getByRole("button", { name: /^Add selection/ });
    await expect(blocked).toBeDisabled();
    await expect(blocked).toHaveText("Add selection");
    await expect(page.locator(".deck-list .deck-card")).toHaveCount(1);
    await closeDeckPanel(page);

    // A selected note joins the order under its own name; the object sheet is hidden
    // while the deck sheet is open, so the footer is clickable.
    await settleCamera(page);
    await clickWorld(page, await widgetCentre(page, b));
    await expect.poll(() => selectedIds(page)).toEqual([b]);
    await openDeckPanel(page);
    const addSelection = page.locator(".deck-foot").getByRole("button", { name: /^Add selection/ });
    await expect(addSelection).toBeEnabled();
    await addSelection.click();
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(1)).toContainText(LONG_NAME);
    await expect(cards.nth(1)).toHaveClass(/is-selected/);

    const text = await panel.innerText();
    expect(text).not.toMatch(INTERNAL_ID);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // Every card keeps its actions inside the panel.
    const outside = await panel.evaluate((el) => {
      const edge = el.getBoundingClientRect().right;
      return [...el.querySelectorAll(".deck-card")]
        .filter((row) => row.getBoundingClientRect().right > edge + 1).length;
    });
    expect(outside).toBe(0);

    await testInfo.attach(`deck-${width}`, {
      body: await panel.screenshot(),
      contentType: "image/png",
    });
  });
}
