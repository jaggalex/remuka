import { expect, test, type Page } from "@playwright/test";
import { ensureProperties, freshBoard, openBoard, openFold, selectKanbanCard, settleCamera } from "./helpers";
import { screenOf } from "./touch-helpers";

/** The order of the layers and «Nudge» (ADR-378): what a person sees after each command. */

interface Seed {
  id: string;
  type?: "sticky_note" | "frame" | "shape" | "text";
  x: number;
  y: number;
  width?: number;
  height?: number;
  parentId?: string;
}
interface Remo {
  widgets: { id: string; type: string; x: number; z?: number }[];
  selectedIds: string[];
  seedNote: (input: Seed) => void;
  probe: (x: number, y: number) => { widget: string | null };
}
const remo = <T,>(page: Page, read: (api: Remo) => T) =>
  page.evaluate(`(${read.toString()})(window.__remo)`) as Promise<T>;
const selected = (page: Page) => remo(page, (api) => api.selectedIds);
const placeOf = async (page: Page, id: string) =>
  (await remo(page, (api) => api.widgets.map(({ id, x }) => ({ id, x })))).find((entry) => entry.id === id)!.x;
/** The object a click at the centre of `id` would take. */
const topAt = async (page: Page, id: string) => {
  const at = await screenOf(page, id);
  return page.evaluate(({ x, y }) => (window as unknown as { __remo: Remo }).__remo.probe(x, y).widget, at);
};
const row = (page: Page, id: string) => page.locator(`.context-menu [data-command="${id}"]`);
const notice = (page: Page) => page.locator(".canvas-notice");
const undo = (page: Page) => page.getByRole("button", { name: /^Undo(?: |$)/ }).first();

async function seed(page: Page, objects: Seed[]) {
  for (const object of objects) {
    await page.evaluate((input) => (window as unknown as { __remo: Remo }).__remo.seedNote(input), object);
  }
  await expect.poll(async () => (await remo(page, (api) => api.widgets.length))).toBeGreaterThanOrEqual(objects.length);
  await settleCamera(page);
}

async function pick(page: Page, id: string, dx = 0) {
  await page.keyboard.press("Escape");
  const at = await screenOf(page, id);
  await page.mouse.click(at.x + dx, at.y);
  await expect.poll(() => selected(page)).toEqual([id]);
}

async function order(page: Page, id: string, command: string, touch = false) {
  const at = await screenOf(page, id);
  if (touch) {
    await page.touchscreen.tap(at.x, at.y);
    await page.locator("[data-object-menu]").tap();
    await page.locator(".context-menu").getByRole("menuitem", { name: "Order", exact: true }).tap();
    await row(page, command).tap();
  } else {
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.locator(".context-menu").getByRole("menuitem", { name: "Order", exact: true }).hover();
    await row(page, command).click();
  }
  await expect(page.locator(".context-menu")).toHaveCount(0);
}

const FRAMED: Seed[] = [
  { id: "frame", type: "frame", x: 0, y: 0, width: 600, height: 420 },
  { id: "shape", type: "shape", x: -60, y: 0, width: 200, height: 120, parentId: "frame" },
  { id: "note", x: 0, y: 0, width: 160, height: 160, parentId: "frame" },
];

test("«Send to back» keeps an object above its frame, and «Nudge» moves it there (UX-084, UX-081)", async ({ page }) => {
  await freshBoard(page, "layer-frame", { template: "empty" });
  await seed(page, FRAMED);
  await order(page, "note", "back");
  await expect.poll(() => topAt(page, "note")).toBe("shape");
  await order(page, "shape", "back");
  await expect.poll(() => topAt(page, "note")).toBe("note");
  await pick(page, "note", 24);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => topAt(page, "note")).toBe("shape");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => topAt(page, "note")).toBe("note");

  await pick(page, "note", 24);
  const before = await placeOf(page, "note");
  await ensureProperties(page);
  await openFold(page, "More settings");
  await page.locator(".selection-row").getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Nudge/ }).click();
  await expect.poll(() => placeOf(page, "note")).toBe(before + 40);
  await undo(page).click();
  await expect.poll(() => placeOf(page, "note")).toBe(before);
});

test("«Send to back» on a section inside a newer one brings its contents up with it (UX-084)", async ({ page }) => {
  await freshBoard(page, "layer-nested", { template: "empty" });
  await seed(page, [
    { id: "inner", type: "frame", x: -600, y: 0, width: 300, height: 300 },
    { id: "note", x: -600, y: 0, width: 160, height: 160, parentId: "inner" },
    { id: "outer", type: "frame", x: 0, y: 0, width: 800, height: 600 },
  ]);
  // Dropped into the newer section, both lie under its plate; the dragged one stays selected.
  await pick(page, "inner", -50);
  const from = await screenOf(page, "inner");
  const to = await screenOf(page, "outer");
  await page.mouse.move(from.x - 50, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x - 50, to.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => topAt(page, "note")).toBe("outer");
  await expect.poll(() => selected(page)).toEqual(["inner"]);
  await page.keyboard.press("ControlOrMeta+Shift+BracketLeft");
  await expect.poll(() => topAt(page, "note")).toBe("note");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => topAt(page, "note")).toBe("outer");
});

test("a step is seen on the first press, in either keyboard layout, by both people (UX-028, UX-068)", async ({ page, context }) => {
  const account = await freshBoard(page, "layer-step", { template: "empty" });
  const side = { width: 120, height: 120 };
  await seed(page, [
    { id: "a", x: -300, y: 0, ...side },
    { id: "b", x: -100, y: 150, ...side },
    { id: "c", x: 60, y: 150, ...side },
    { id: "d", x: 220, y: 150, ...side },
    { id: "e", x: -260, y: 0, ...side },
  ]);
  const other = await context.newPage();
  await openBoard(other, account.slug, { template: "empty" });
  await expect.poll(() => remo(other, (api) => api.widgets.length)).toBe(5);
  await settleCamera(other);

  await pick(page, "e", 14);
  await page.keyboard.press("ControlOrMeta+BracketLeft");
  await expect.poll(() => topAt(page, "e")).toBe("a");
  await expect.poll(() => topAt(other, "e")).toBe("a");
  // Nothing more to pass: the key says why, stays in the room, and the row is off.
  await page.keyboard.press("ControlOrMeta+BracketLeft");
  await expect(notice(page)).toContainText("Already at the bottom");
  await page.keyboard.press("Shift+F10");
  await page.locator(".context-menu").getByRole("menuitem", { name: "Order", exact: true }).click();
  await expect(row(page, "backward")).toBeDisabled();
  await expect(row(page, "front")).toContainText("⇧⌘]");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".context-menu")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  await expect.poll(() => topAt(page, "e")).toBe("e");
  await page.keyboard.press("ControlOrMeta+Shift+BracketLeft");
  await expect.poll(() => topAt(page, "e")).toBe("a");
  // The Russian layout sends another character from the same place.
  const russian = (key: string, code: string, shiftKey: boolean) =>
    page.evaluate((init) => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { ...init, ctrlKey: true, bubbles: true, cancelable: true }));
    }, { key, code, shiftKey });
  await russian("Ъ", "BracketRight", true);
  await expect.poll(() => topAt(page, "e")).toBe("e");
  await russian("х", "BracketLeft", false);
  await expect.poll(() => topAt(page, "e")).toBe("a");

  // The German layout types «+» there, and that is the zoom of the browser.
  const kept = await page.evaluate(() => document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "+", code: "BracketRight", ctrlKey: true, bubbles: true, cancelable: true })));
  expect(kept, "the browser keeps Ctrl and «+»").toBe(true);
  expect(await topAt(page, "e")).toBe("a");

  // While text is typed the keys belong to the editor.
  const text = await screenOf(page, "e");
  await page.mouse.dblclick(text.x + 14, text.y);
  await expect(page.locator(".inline-editor")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  await page.keyboard.type("ok");
  expect(await topAt(page, "e")).toBe("a");
});

test("a card has no order commands, and its keys change nothing (UX-072)", async ({ page }) => {
  await freshBoard(page, "layer-card");
  const card = await selectKanbanCard(page);
  await openFold(page, "More settings");
  await expect(page.locator(".selection-row").getByRole("button", { name: "Copy", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bring forward", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Hide the panel", exact: true }).click();
  await settleCamera(page);

  const address = page.url();
  for (const key of ["BracketLeft", "BracketRight", "Shift+BracketLeft", "Shift+BracketRight"]) {
    await page.keyboard.press(`ControlOrMeta+${key}`);
  }
  await expect(notice(page)).toHaveCount(0);
  await expect(undo(page)).toBeDisabled();
  expect(page.url()).toBe(address);
  expect(await selected(page)).toEqual([card]);

  await page.keyboard.press("Shift+F10");
  await expect(row(page, "copy")).toBeVisible();
  await expect(page.locator(".context-menu").getByRole("menuitem", { name: "Order", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("dialog").getByRole("combobox").fill("layer");
  await expect(page.getByRole("option", { name: /Bring to front|Send backward/ })).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the touch menu keeps an object above its frame (UX-084)", async ({ page }) => {
    await freshBoard(page, "layer-touch", { template: "empty" });
    await seed(page, FRAMED);
    await order(page, "note", "back", true);
    await expect.poll(() => topAt(page, "note")).toBe("shape");
    await order(page, "shape", "back", true);
    await expect.poll(() => topAt(page, "note")).toBe("note");
  });
});
