import { expect, type Page } from "@playwright/test";
import { board, eachCase, test } from "./touch-helpers";

/** One tap does one thing: its click presses nothing that came under the finger (ADR-366 §1). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

/** The rail's shape tool, armed: the next tap on the canvas puts the shape in the free part. */
async function putShape(page: Page, at: { x: number; y: number }) {
  await page.locator(".tool-rail").getByRole("button", { name: "Фигура", exact: true }).tap();
  // The rail waits 400 ms for a second press before it arms a series tool.
  await page.waitForTimeout(600);
  await page.touchscreen.tap(at.x, at.y);
  await expect(page.locator(".shape-selection-bar")).toBeVisible();
}

/** What a press leaves behind: objects, open windows and a line that waits for its second end. */
const pressed = async (page: Page) => ({
  objects: (await board(page)).widgets.length,
  open: await page.locator(".rm-popover, .rm-menu, .context-menu, .edge-continue-card").count(),
  line: await page.getByText("Выберите второй объект").isVisible(),
});

const CONTROLS: [string, string][] = [
  ["the button that draws a line", '.shape-selection-bar button[aria-label="Соединить"]'],
  ["the button of the object menu", ".shape-selection-bar [data-object-menu]"],
  ["the button of the shape style", '.shape-selection-bar button[aria-label^="Стиль фигуры"]'],
  ["the «+» beside the shape", ".edge-continue"],
];

for (const screen of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
  const size = `${screen.width}×${screen.height}`;
  test(`a tap that puts a shape presses nothing that appears under the finger at ${size}`, async ({ page }) => {
    await page.setViewportSize(screen);
    await eachCase(page, { tag: "touch-taps" }, CONTROLS, ([name]) => `${name}, ${size}`, async ([, selector]) => {
      // A first shape shows where the control will be; a reloaded page puts the next one there again.
      const places: { x: number; y: number }[] = [];
      for (const turn of ["look", "tap"] as const) {
        await page.reload();
        await expect(page.locator(".tool-rail")).toBeVisible();
        if (turn === "look") {
          await putShape(page, { x: screen.width - 60, y: screen.height / 2 });
          const control = page.locator(selector).last();
          await expect(control).toBeVisible();
          await page.waitForTimeout(400);
          const box = (await control.boundingBox())!;
          places.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
          await page.locator(".tool-history-button").first().tap();
          await expect.poll(async () => (await board(page)).widgets.length).toBe(0);
          await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
        } else {
          await putShape(page, places[0]!);
        }
      }
      await page.waitForTimeout(400);
      // Read once: a message that goes away by itself would pass an expectation that waits.
      expect(await pressed(page), "nothing was pressed").toEqual({ objects: 1, open: 0, line: false });
      const under = await page.evaluate(({ at, selector }) =>
        Boolean(document.elementFromPoint(at.x, at.y)?.closest(selector)), { at: places[0]!, selector });
      expect(under, "the control did come under the finger").toBe(true);
      if (selector === ".edge-continue") return;
      // A press meant for the control still works: by a key at once, or by the next tap.
      if (selector.includes("Стиль")) {
        await page.locator(selector).focus();
        await page.keyboard.press("Enter");
      } else await page.locator(selector).tap();
      await expect.poll(() => pressed(page)).not.toEqual({ objects: 1, open: 0, line: false });
    });
  });
}
