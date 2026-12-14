import { expect, test } from "@playwright/test";
import { freshBoard, openBoardMenu, seedObject, setAccountTheme, waitForBoardEditor } from "./helpers";

for (const width of [1360, 390]) {
  test("illustrate a sticker, replace and remove at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const { boardId } = await freshBoard(page, "visual" + width, { template: "empty" });
    await seedObject(page, boardId, {
      type: "sticky_note",
      x: 400,
      y: 300,
      width: 220,
      height: 220,
      content: "Launch",
      back: "Private",
    });
    await page.route("**/api/config", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), stickerVisuals: true } });
    });
    if (width === 390) await setAccountTheme(page, "dark");
    else await page.reload();
    await waitForBoardEditor(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Fit").click();
    await page.waitForTimeout(400);
    const canvas = page.locator(".layer.overlay");
    await canvas.click();

    await button("Illustration").click();
    await expect(page.locator(".visual-grid button")).toHaveCount(12);
    await expect(button("Search")).toBeInViewport({ ratio: 0.95 });
    await page.screenshot({ path: info.outputPath("picker.png") });
    await button("Launch").click();
    await expect(page.locator(".visual-grid")).toBeHidden();
    await page.screenshot({ path: info.outputPath("art.png") });
    await button("Illustration").click();
    await expect(button("Launch")).toHaveAttribute("aria-pressed", "true");
    await button("Emoji").click();
    await expect(button("🥳")).toBeInViewport();
    await page.screenshot({ path: info.outputPath("emojis.png") });
    await page.getByRole("searchbox").fill("👩🏽‍💻");
    await button("👩🏽‍💻").click();
    await expect(page.getByRole("searchbox")).toBeHidden();
    await page.screenshot({ path: info.outputPath("emoji.png") });
    await button("Illustration").click();
    await expect(button("Emoji")).toHaveAttribute("aria-pressed", "true");
    await expect(button("👩🏽‍💻")).toHaveAttribute("aria-pressed", "true");
    await button("Remove illustration").click();
    await button("Illustration").click();
    await expect(button("Launch")).toHaveAttribute("aria-pressed", "false");
    await expect(button("Remove illustration")).toHaveCount(0);
    if (width === 1360) {
      await button("Launch").click();
      await canvas.dblclick();
      const editor = page.locator(".inline-editor");
      await expect(editor).toBeVisible();
      await expect(editor).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(editor).toContainText("Launch");
      await page.screenshot({ path: info.outputPath("editing.png") });
      await page.mouse.click(1100, 520);
      await expect(editor).toBeHidden();
      await openBoardMenu(page);
      await page.getByRole("menuitem", { name: /^Export/ }).click();
      const dialog = page.locator(".export-dialog");
      for (const format of ["PNG", "PDF"]) {
        if (format === "PDF") await dialog.locator(".export-choice", { hasText: "PDF" }).click();
        const [file] = await Promise.all([
          page.waitForEvent("download"),
          dialog.getByRole("button", { name: "Download " + format, exact: true }).click(),
        ]);
        await file.saveAs(info.outputPath("sticker." + format.toLowerCase()));
        await expect(page.locator(".export-status.done")).toBeVisible({timeout:20000});
      }
    }
  });
}
