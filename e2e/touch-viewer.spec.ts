import { expect, test, type Page } from "@playwright/test";
import { openBoard, register } from "./helpers";
import { bareCanvas, board, pinch, screenOf, touch } from "./touch-helpers";

/** The picture viewer and the plates under a finger (ADR-360, audit package PKG-01). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];

async function roomWithPicture(page: Page, screen: { width: number; height: number }): Promise<string> {
  await page.setViewportSize(screen);
  const account = await register(page, "touch-viewer");
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  const png = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#3366cc";
    ctx.fillRect(0, 0, 1200, 800);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }));
  const choosing = page.waitForEvent("filechooser");
  const direct = page.locator(".tool-rail").getByRole("button", { name: "Изображение", exact: true });
  await direct.tap();
  await (await choosing).setFiles({ name: "scheme.png", mimeType: "image/png", buffer: png });
  await expect.poll(async () => (await board(page)).widgets.length, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(300);
  return (await board(page)).widgets[0]!.id;
}

for (const screen of SCREENS) {
  const size = `${screen.width}×${screen.height}`;

  test(`two fingers zoom the picture in the viewer at ${size} (UX-127, UX-128)`, async ({ page }) => {
    const id = await roomWithPicture(page, screen);
    const camera = (await board(page)).camera;
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.getByRole("button", { name: "Открыть", exact: true }).tap();
    const picture = page.locator(".image-lightbox-picture");
    await expect(picture).toBeVisible();
    if (page.context().browser()!.browserType().name() === "webkit") {
      // The blurred scrim is repainted without a graphics card here, a second for every frame.
      await page.addStyleTag({ content: ".rm-lightbox-scrim { backdrop-filter: none !important; }" });
    }

    const box = async () => (await picture.boundingBox())!;
    await expect.poll(async () => (await box()).width).toBeLessThan(1200);
    const start = await box();
    const centre = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
    for (let round = 0; round < 3; round += 1) {
      await touch(page, pinch(centre, 80, 300));
      await expect.poll(async () => (await box()).width / start.width).toBeCloseTo(3.75, 1);
      const wide = await box();
      expect(Math.abs(wide.x + wide.width / 2 - centre.x)).toBeLessThan(3);
      expect(Math.abs(wide.y + wide.height / 2 - centre.y)).toBeLessThan(3);
      await touch(page, pinch(centre, 300, 80));
      await expect.poll(async () => (await box()).width / start.width).toBeCloseTo(1, 1);
      expect(Math.abs((await box()).x - start.x)).toBeLessThan(3);
    }
    // One finger still drags the picture, and the board behind it has not moved.
    await touch(page, [{ from: centre, to: { x: centre.x + 40, y: centre.y + 20 } }]);
    await expect.poll(async () => Math.round((await box()).x - start.x)).toBe(40);
    const after = await board(page);
    expect(after.camera).toEqual(camera);
    expect(after.pageScale).toBe(1);
    await expect(page.locator(".rm-lightbox").getByText(/щип/i)).toBeVisible();
    await expect(page.getByText(/[Кк]олес/)).toHaveCount(0);
  });

  test(`the canvas plate speaks of touch and leaves the handles free at ${size} (UX-128)`, async ({ page }) => {
    const id = await roomWithPicture(page, screen);
    const plate = page.locator(".canvas-hint");
    const at = await screenOf(page, id);
    // With nothing selected the plate is there, in touch words.
    const bare = await bareCanvas(page, 30, 30);
    await page.touchscreen.tap(bare.x, bare.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([]);
    await expect(plate).toBeVisible();
    await expect(plate).toContainText(/тап/i);
    await expect(plate).not.toContainText(/клик/i);

    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await page.waitForTimeout(200);
    const covered = await page.evaluate((wanted) => {
      const { camera, widgets } = (window as unknown as { __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: { id: string; x: number; y: number; width: number; height: number }[];
      } }).__remo;
      const element = document.querySelector(".canvas-hint");
      if (!element || getComputedStyle(element).visibility === "hidden") return false;
      const plate = element.getBoundingClientRect();
      const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
      const widget = widgets.find((entry) => entry.id === wanted)!;
      const x = rect.left + rect.width / 2 + (widget.x - camera.x) * camera.zoom;
      const y = rect.top + rect.height / 2 + (widget.y - camera.y) * camera.zoom;
      // The round handle hangs about 30 px outside the lower right corner.
      const reach = 34;
      const w = (widget.width * camera.zoom) / 2 + reach;
      const h = (widget.height * camera.zoom) / 2 + reach;
      return plate.left < x + w && plate.right > x - w && plate.top < y + h && plate.bottom > y - h;
    }, id);
    expect(covered).toBe(false);
  });
}
