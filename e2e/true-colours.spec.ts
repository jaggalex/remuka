import { expect, test, type Page } from "@playwright/test";
import { createShape, ensureProperties, freshBoard, seedStableNote, settleCamera } from "./helpers";
import { screenOf } from "./touch-helpers";

/** Every place that sets a colour or a text size says what the object really has (ADR-374). */

interface Item { id: string; type: string; style?: { textColor?: string; strokeColor?: string } | null }
const widgets = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { widgets: Item[] } }).__remo.widgets);
const board = (page: Page) => page.locator("aside.inspector");

/** The painted ink nearest to grey 600 inside the object: how far the darkest pixel is from it. */
async function darkestPixel(page: Page, id: string): Promise<number> {
  const at = await screenOf(page, id);
  const shot = await page.screenshot({ clip: { x: at.x - 60, y: at.y - 24, width: 120, height: 48 } });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    let least = 255;
    for (let at = 0; at < pixels.length; at += 4) least = Math.min(least, pixels[at]!);
    return least;
  }, shot.toString("base64"));
}

async function chooseInk(page: Page, name: string) {
  await page.locator("canvas.layer.overlay").focus();
  await page.keyboard.press("Shift+F10");
  await page.locator(".context-menu").getByRole("menuitem", { name: "Text", exact: true }).click();
  await page.getByRole("menuitem", { name: "Text colour", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await expect(page.locator(".context-menu")).toHaveCount(0);
}

/** One selected shape with letters, the panel open. */
async function shapeWithPanel(page: Page, tag: string) {
  await freshBoard(page, tag, { template: "empty" });
  const id = await createShape(page, "Rectangle");
  await page.keyboard.press("Enter");
  await page.keyboard.type("MMMM");
  await page.keyboard.press("Escape");
  await settleCamera(page);
  const at = await screenOf(page, id);
  await page.mouse.click(at.x, at.y);
  await ensureProperties(page);
  return id;
}

/** Two notes and the line between them, made by hand; the line is selected. */
async function lineWithWindow(page: Page, tag: string) {
  await freshBoard(page, tag, { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -100, text: "A" });
  await seedStableNote(page, { id: "note-b", x: 260, y: -100, text: "B" });
  await settleCamera(page);
  const [a, b] = [await screenOf(page, "note-a"), await screenOf(page, "note-b")];
  await page.mouse.click(a.x, a.y);
  await page.locator(".note-selection-bar").getByRole("button", { name: "Connect", exact: true }).click();
  await page.mouse.click(b.x, b.y);
  await expect.poll(async () => (await widgets(page)).some((entry) => entry.type === "connector")).toBe(true);
  await page.keyboard.press("Escape");
  await page.mouse.click((a.x + b.x) / 2 + 40, (a.y + b.y) / 2);
  const button = page.locator(".connector-bar .sb-line-colour");
  await button.click();
  return { button, window: page.getByRole("dialog", { name: "Line", exact: true }) };
}

test("the text colour of a shape reads the same in the menu, the bar and the panel (UX-085)", async ({ page }) => {
  const id = await shapeWithPanel(page, "true-ink");
  await board(page).getByText("More settings", { exact: true }).click();
  const field = board(page).getByRole("combobox", { name: "Text colour" });
  const shown = () => field.evaluate((select: HTMLSelectElement) => select.selectedOptions[0]!.textContent);
  await expect.poll(shown).toBe("Auto — from fill");

  for (const [name, row] of [["Graphite", null], ["Deep blue", null], ["Black", "Black"], ["Dark", "Dark"]] as const) {
    await chooseInk(page, name);
    await expect.poll(shown).toBe(name);
    await page.locator(".shape-selection-bar .sb-colour:not(.sb-shape-border)").click();
    const window = page.getByRole("dialog", { name: "Shape style" });
    const section = window.locator(".cw-section").last();
    await expect(section.locator(".cw-value")).toHaveText(name);
    if (row) await expect(section.getByRole("radio", { name: row, exact: true })).toBeChecked();
    else await expect(section.getByRole("radio", { checked: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    if (name === "Graphite") expect(await darkestPixel(page, id), "the letters are graphite, not Auto").toBeGreaterThan(70);
  }
  // «Dark» of the panel is a colour too, not Auto under another name.
  await field.selectOption({ label: "Auto — from fill" });
  await expect.poll(async () => (await widgets(page)).find((entry) => entry.id === id)!.style?.textColor).toBeUndefined();
  await field.selectOption({ label: "Dark" });
  await expect.poll(shown).toBe("Dark");
});

test("the note under the text size speaks about the object and the mode it is in (UX-088)", async ({ page }) => {
  await shapeWithPanel(page, "true-size");
  await expect(board(page)).toContainText(/Auto fits the text to the shape — \d+ px now\./);
  await board(page).getByRole("button", { name: "A+", exact: true }).click();
  await expect(board(page)).toContainText(/Size set by hand: \d+ px\. Auto will fit it again\./);
  await expect(board(page)).not.toContainText("Auto fits");
});

test("the line's colour button names Auto and the chosen colour (UX-092)", async ({ page }) => {
  const { button, window } = await lineWithWindow(page, "true-line");
  await expect(button).toHaveAccessibleName("Line: Auto");
  for (const name of ["Graphite", "Deep blue"]) {
    await window.getByRole("radio", { name, exact: true }).click();
    await expect(button).toHaveAccessibleName(`Line: ${name}`);
  }
});

test("the «Plain» preset gives a coloured line its Auto back (UX-093)", async ({ page }) => {
  const { window } = await lineWithWindow(page, "plain-line");
  const colour = async () => (await widgets(page)).find((entry) => entry.type === "connector")!.style?.strokeColor;
  await window.getByRole("radio", { name: "Deep blue", exact: true }).click();
  await expect.poll(colour).toBe("#1a6ad8");
  const plain = window.getByRole("button", { name: "Plain", exact: true });
  await plain.click();
  await expect(plain).toHaveClass(/is-selected/);
  await expect.poll(colour).toBeUndefined();
});
