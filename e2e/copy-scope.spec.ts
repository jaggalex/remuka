import { expect, test, type Page } from "@playwright/test";
import { ensureProperties, freshBoard, seedConnector, seedStableNote, settleCamera } from "./helpers";
import { screenOf } from "./touch-helpers";

/**
 * What a copy takes (ADR-373): a line only with both of its objects, the room's timer never.
 * Copy, cut and duplicate are one rule on the menu, the panel and the keys.
 */

const LINE = "A connector is copied only with both of its objects — select them too";
const TIMER = "A room has one timer, so it is not copied";
const COMMANDS = ["copy", "cut", "duplicate"];
const KEYS = ["c", "x", "d"];

interface Item { id: string; type: string; x: number; y: number }
const widgets = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { widgets: Item[] } }).__remo.widgets);
const total = async (page: Page, type: string) =>
  (await widgets(page)).filter((entry) => entry.type === type).length;
const selected = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds);
const notice = (page: Page) => page.locator(".canvas-notice");

async function pick(page: Page, at: { x: number; y: number }, id: string, add = false) {
  if (add) await page.keyboard.down("Shift");
  await page.mouse.click(at.x, at.y);
  if (add) await page.keyboard.up("Shift");
  await expect.poll(() => selected(page)).toContain(id);
}

/** Two notes joined by a line; the middle of the line is a free spot to click. */
async function joined(page: Page, tag: string) {
  const { boardId } = await freshBoard(page, tag, { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -100, text: "A" });
  await seedStableNote(page, { id: "note-b", x: 260, y: -100, text: "B" });
  const line = await seedConnector(page, boardId, "note-a", "note-b");
  await expect.poll(() => total(page, "connector")).toBe(1);
  await settleCamera(page);
  const [a, b] = [await screenOf(page, "note-a"), await screenOf(page, "note-b")];
  return { line, a, b, middle: { x: (a.x + b.x) / 2 + 40, y: (a.y + b.y) / 2 } };
}

async function startTimer(page: Page) {
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await page.getByRole("button", { name: "10 min", exact: true }).click();
  await expect.poll(() => total(page, "timer")).toBe(1);
  await settleCamera(page);
  const id = (await widgets(page)).find((entry) => entry.type === "timer")!.id;
  return { id, at: await screenOf(page, id) };
}

/** Menu, panel and keys refuse the selection for one reason, and nothing changes. */
async function refusedEverywhere(page: Page, at: { x: number; y: number }, reason: string) {
  const before = (await widgets(page)).map((entry) => entry.id).sort();
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.locator(".context-menu-note")).toHaveText(reason);
  for (const id of COMMANDS) {
    await expect(page.locator(`.context-menu [data-command="${id}"]`)).toBeDisabled();
  }
  await page.keyboard.press("Escape");
  await ensureProperties(page);
  for (const name of ["Copy", "Cut", "Duplicate"]) {
    const icon = page.locator(".selection-row").getByRole("button", { name, exact: true });
    await expect(icon).toHaveAttribute("aria-disabled", "true");
  }
  await page.locator(".inspector-head").getByRole("button", { name: "Hide the panel", exact: true }).click();
  await expect(page.locator("aside.inspector")).toBeHidden();
  await settleCamera(page);
  for (const key of KEYS) {
    await page.keyboard.press(`ControlOrMeta+${key}`);
    await expect(notice(page)).toHaveText(new RegExp(reason));
  }
  expect((await widgets(page)).map((entry) => entry.id).sort()).toEqual(before);
}

test("a line alone is not copied, cut or duplicated, and the clipboard keeps what it had (UX-089)", async ({ page }) => {
  const { line, a, b, middle } = await joined(page, "copy-line");
  await pick(page, a, "note-a");
  await page.keyboard.press("ControlOrMeta+c");
  await pick(page, middle, line);
  await refusedEverywhere(page, middle, LINE);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(() => total(page, "sticky_note")).toBe(3);
  expect(await total(page, "connector")).toBe(1);
  await page.keyboard.press("ControlOrMeta+z");

  // With both of its objects the line goes along, as before.
  await page.keyboard.press("Escape");
  await pick(page, a, "note-a");
  await pick(page, b, "note-b", true);
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(() => total(page, "connector")).toBe(2);
  expect(await total(page, "sticky_note")).toBe(4);
});

test("the timer is not copied, alone or with a note, and cutting leaves it in the room (UX-109)", async ({ page }) => {
  await freshBoard(page, "copy-timer", { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -260, text: "A" });
  const timer = await startTimer(page);
  await refusedEverywhere(page, timer.at, TIMER);

  const note = await screenOf(page, "note-a");
  await page.keyboard.press("Escape");
  await pick(page, note, "note-a");
  await pick(page, timer.at, timer.id, true);
  await page.keyboard.press("ControlOrMeta+d");
  await expect(notice(page)).toContainText("Everything is copied except the timer");
  await expect.poll(() => total(page, "sticky_note")).toBe(2);
  await page.keyboard.press("ControlOrMeta+z");

  await page.keyboard.press("Escape");
  await pick(page, note, "note-a");
  await pick(page, timer.at, timer.id, true);
  await page.keyboard.press("ControlOrMeta+x");
  await expect(notice(page)).toContainText("Everything is cut except the timer");
  await expect.poll(() => total(page, "sticky_note")).toBe(0);
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(() => total(page, "sticky_note")).toBe(1);
  expect((await widgets(page)).filter((entry) => entry.type === "timer").map((entry) => entry.id)).toEqual([timer.id]);
});

test("a timer copied by an older tab is not pasted into another room (UX-109)", async ({ page }) => {
  const box = { parentId: null, y: 0, width: 200, height: 120 };
  const widgetsCopied = [
    { ...box, id: "old-note", type: "sticky_note", x: 0 },
    { ...box, id: "old-timer", type: "timer", x: 300, timer: { durationMs: 60000, endsAt: null, remainingMs: null, state: "idle", setBy: "A" } },
  ];
  await page.addInitScript((copied) => {
    const text = JSON.stringify({ kind: "remo/fragment", version: 1, fragment: {
      version: 1, widgets: copied, texts: {}, kanbans: {}, placements: {}, roots: copied.map((entry) => entry.id),
    } });
    Object.defineProperty(navigator, "clipboard", { value: { readText: async () => text, writeText: async () => undefined } });
  }, widgetsCopied);
  await freshBoard(page, "paste-timer", { template: "empty" });
  await page.locator("canvas.layer.overlay").focus();
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(() => total(page, "sticky_note")).toBe(1);
  expect(await total(page, "timer")).toBe(0);
  await expect(notice(page)).toContainText("except the timer");
});
