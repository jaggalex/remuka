import { expect, test, type Page } from "@playwright/test";
import { freshBoard, startPresentation } from "./helpers";
import { boardWithNote } from "./popup-helpers";
import { board, worldAt } from "./touch-helpers";

/** The camera under a mouse and a Mac trackpad (ADR-360, audit package PKG-01). */

const ways = [
  { name: "the middle button", button: "middle" as const },
  { name: "the right button", button: "right" as const },
  { name: "Alt and the left button", button: "left" as const, key: "Alt" },
];

for (const way of ways) {
  test(`the wheel keeps its work during a pan with ${way.name} (UX-111)`, async ({ page }) => {
    await boardWithNote(page, "camera-pan");
    for (const zoom of [true, false]) {
      await page.mouse.move(1100, 300);
      if (way.key) await page.keyboard.down(way.key);
      const held = await worldAt(page, { x: 1100, y: 300 });
      await page.mouse.down({ button: way.button });
      await page.mouse.move(1200, 350, { steps: 5 });
      const panned = await worldAt(page, { x: 1200, y: 350 });
      expect(Math.hypot(panned.x - held.x, panned.y - held.y)).toBeLessThan(0.5);

      const before = (await board(page)).camera;
      if (zoom) await page.keyboard.down("Control");
      await page.mouse.wheel(0, zoom ? -100 : 200);
      await expect.poll(async () => (await board(page)).camera).not.toEqual(before);
      if (zoom) await page.keyboard.up("Control");
      const turned = (await board(page)).camera;

      await page.mouse.move(1201, 350);
      await expect.poll(async () => (await board(page)).camera.x).not.toBe(turned.x);
      const after = (await board(page)).camera;
      expect(after.zoom).toBe(turned.zoom);
      expect((turned.x - after.x) * after.zoom).toBeCloseTo(1, 3);
      expect(after.y).toBeCloseTo(turned.y, 6);
      await page.mouse.up({ button: way.button });
      if (way.key) await page.keyboard.up(way.key);
      await page.keyboard.press("Escape");
    }
  });
}

/** What Safari sends for a trackpad pinch; `wheel` adds the `ctrlKey` wheel of other browsers. */
async function safariPinch(page: Page, at: { x: number; y: number }, scales: number[], wheel = false) {
  return page.evaluate(({ at, scales, wheel }) => {
    const target = document.elementFromPoint(at.x, at.y)!;
    const send = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { scale: { value: scale }, clientX: { value: at.x }, clientY: { value: at.y } });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const refused = [send("gesturestart", 1)];
    for (const scale of scales) {
      refused.push(send("gesturechange", scale));
      if (wheel) target.dispatchEvent(new WheelEvent("wheel", {
        ctrlKey: true, deltaY: -20, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true,
      }));
    }
    send("gestureend", scales.at(-1)!);
    return refused.every(Boolean);
  }, { at, scales, wheel });
}

test("a Safari trackpad pinch zooms the board around the pointer (UX-165)", async ({ page }) => {
  await boardWithNote(page, "camera-safari");
  const at = { x: 1000, y: 300 };
  const percent = page.locator(".canvas-hud");
  for (const wheel of [false, true]) {
    const before = (await board(page)).camera;
    const held = await worldAt(page, at);
    const label = await percent.textContent();
    // The browser must not enlarge the page as well.
    expect(await safariPinch(page, at, [1.2, 1.5, 2], wheel)).toBe(true);
    await expect.poll(async () => (await board(page)).camera.zoom / before.zoom).toBeCloseTo(2, 2);
    const now = await worldAt(page, at);
    expect(Math.hypot(now.x - held.x, now.y - held.y)).toBeLessThan(0.5);
    expect(await percent.textContent()).not.toBe(label);
    await safariPinch(page, at, [0.7, 0.5]);
    await expect.poll(async () => (await board(page)).camera.zoom / before.zoom).toBeCloseTo(1, 2);
  }

  // Over the header the page is still not enlarged, and the board does not answer.
  const { camera } = await board(page);
  expect(await safariPinch(page, { x: 600, y: 10 }, [1.5])).toBe(true);
  expect((await board(page)).camera).toEqual(camera);
  // The ordinary `ctrlKey` wheel works after a gesture as before it.
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await board(page)).camera.zoom).toBeGreaterThan(camera.zoom);
});

test("a Safari trackpad pinch over a slide leaves the board under the show alone (UX-165)", async ({ page }) => {
  await freshBoard(page, "camera-show");
  await startPresentation(page);
  await expect(page.locator(".deck-stage.is-presenter")).toBeVisible();
  const { camera } = await board(page);
  expect(await safariPinch(page, { x: 700, y: 400 }, [1.5, 2])).toBe(true);
  // The camera is painted a frame later: a pinch the board did take would show by then.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect((await board(page)).camera).toEqual(camera);
});
