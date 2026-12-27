import { expect, test, type Page } from "@playwright/test";
import { ensureProperties, freshBoard, openBoard, openDeckPanel, register, seedConnector, seedStableNote, settleCamera } from "./helpers";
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
  const { boardId, orgId, slug } = await freshBoard(page, tag, { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -100, text: "A" });
  await seedStableNote(page, { id: "note-b", x: 260, y: -100, text: "B" });
  // The notes were made in the page; the server may not have them at the first attempt.
  let line = "";
  await expect(async () => {
    line = await seedConnector(page, boardId, "note-a", "note-b");
  }).toPass({ timeout: 10_000 });
  await expect.poll(() => total(page, "connector")).toBe(1);
  await settleCamera(page);
  const [a, b] = [await screenOf(page, "note-a"), await screenOf(page, "note-b")];
  return { boardId, orgId, slug, line, a, b, middle: { x: (a.x + b.x) / 2 + 40, y: (a.y + b.y) / 2 } };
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
  await expect(notice(page)).toContainText("The timer is not copied");
  await expect.poll(() => total(page, "sticky_note")).toBe(2);
  await page.keyboard.press("ControlOrMeta+z");

  await page.keyboard.press("Escape");
  await pick(page, note, "note-a");
  await pick(page, timer.at, timer.id, true);
  await page.keyboard.press("ControlOrMeta+x");
  await expect(notice(page)).toContainText("The timer stays in place");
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
  await expect(notice(page)).toContainText("The timer is not copied");
});

const LOST = /1 connector is deleted and is not on the clipboard.*⌘Z brings it back/;
const SKIPPED = "1 connector is not copied";

test("a cut that deletes a line says so, selected or not, and the timer's reason is kept (UX-089)", async ({ page }) => {
  const { line, a, b, middle } = await joined(page, "cut-line");
  const timer = await startTimer(page);
  // The line is outside the selection: it dies with its note all the same.
  await page.keyboard.press("Escape");
  await pick(page, a, "note-a");
  await page.keyboard.press("ControlOrMeta+x");
  await expect(notice(page)).toHaveText(LOST);
  expect(await total(page, "connector")).toBe(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => total(page, "connector")).toBe(1);
  // The sentence is about the last action only: an undo and the next whole copy take it down.
  await expect(notice(page)).toHaveCount(0, { timeout: 1500 });
  await pick(page, a, "note-a");
  await page.keyboard.press("ControlOrMeta+x");
  await expect(notice(page)).toHaveText(LOST);
  await pick(page, b, "note-b");
  await page.keyboard.press("ControlOrMeta+d");
  await expect(notice(page)).toHaveCount(0, { timeout: 1500 });
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => total(page, "connector")).toBe(1);

  await page.keyboard.press("Escape");
  await pick(page, middle, line);
  await pick(page, a, "note-a", true);
  await pick(page, timer.at, timer.id, true);
  await page.keyboard.press("ControlOrMeta+x");
  await expect(notice(page)).toHaveText(LOST);
  await expect(notice(page)).toContainText("The timer stays in place");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => total(page, "connector")).toBe(1);
  expect(await total(page, "sticky_note")).toBe(2);
});

test("a selected line that is not copied is named, a line outside the selection is not (UX-089)", async ({ page }) => {
  const { line, a, middle } = await joined(page, "skip-line");
  await pick(page, a, "note-a");
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(() => total(page, "sticky_note")).toBe(3);
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => total(page, "sticky_note")).toBe(2);

  await page.keyboard.press("Escape");
  await pick(page, middle, line);
  await pick(page, a, "note-a", true);
  await page.keyboard.press("ControlOrMeta+c");
  await expect(notice(page)).toContainText(SKIPPED);
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+d");
  await expect(notice(page)).toContainText(SKIPPED);
  expect(await total(page, "connector")).toBe(1);
});

test("duplicating a slide says that the timer did not go with it (UX-109)", async ({ page }) => {
  await freshBoard(page, "slide-timer", { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -260, text: "A" });
  const timer = await startTimer(page);
  const note = await screenOf(page, "note-a");
  await page.keyboard.press("Escape");
  await pick(page, note, "note-a");
  await openDeckPanel(page);
  await page.locator(".deck-panel").getByRole("button", { name: "Add selection" }).first().click();
  const card = page.locator(".deck-panel .deck-card").first();
  await expect(card).toBeVisible();
  await page.locator(".deck-close").click();
  await settleCamera(page);
  const at = await screenOf(page, "note-a");
  await page.mouse.click(at.x, at.y);
  await pick(page, await screenOf(page, timer.id), timer.id, true);
  await page.keyboard.press("ControlOrMeta+g");
  await openDeckPanel(page);
  await card.hover();
  await card.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect.poll(() => total(page, "sticky_note")).toBe(2);
  expect(await total(page, "timer")).toBe(1);
  await expect(page.getByText("The timer is not copied: a room has one")).toBeVisible();
});

test("Escape closes the menu after a press on an icon that is off (UX-089)", async ({ page }) => {
  const { line, a, middle } = await joined(page, "menu-escape");
  const menu = page.locator(".context-menu").first();
  const closes = async (at: { x: number; y: number }, command: string) => {
    await page.mouse.click(at.x, at.y, { button: "right" });
    await expect(menu).toBeVisible();
    const off = page.locator(`[role="menu"] [data-command="${command}"]`).first();
    await expect(off).toBeDisabled();
    const box = (await off.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(menu).toBeVisible();
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="menu"]')))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  };
  await closes(middle, "copy");
  expect(await selected(page)).toEqual([line]);
  await pick(page, a, "note-a");
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await expect(page.locator(".badge-lock").first()).toBeVisible();
  await closes(a, "cut");
  // The arrows go on from the same place.
  await page.mouse.click(a.x, a.y, { button: "right" });
  await menu.locator(".context-menu-title").click();
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitem");
});

test("a reader hears about the role on ⌘X and ⌘D, not how to copy the line (UX-089)", async ({ page, browser }) => {
  const room = await joined(page, "reader-keys");
  const context = await browser.newContext({ locale: "en-US" });
  const other = await context.newPage();
  try {
    const { email } = await register(other, "reader");
    const { user } = (await (await other.request.get("/api/auth/me")).json()) as { user: { id: string } };
    const invited = await page.request.post(`/api/orgs/${room.orgId}/invitations`, { data: { email } });
    const { url } = (await invited.json()) as { url: string };
    const joinedOrg = await other.request.post("/api/invitations/accept", {
      data: { token: new URL(url).searchParams.get("invite") },
    });
    expect(joinedOrg.ok(), await joinedOrg.text()).toBeTruthy();
    for (const role of ["viewer", "commenter"]) {
      const granted = await page.request.post(`/api/boards/${room.boardId}/grants`, {
        data: { subjectType: "user", subjectId: user.id, role },
      });
      expect(granted.ok(), await granted.text()).toBeTruthy();
      await openBoard(other, room.slug);
      await expect.poll(() => total(other, "connector")).toBe(1);
      await settleCamera(other);
      const [a, b] = [await screenOf(other, "note-a"), await screenOf(other, "note-b")];
      await pick(other, { x: (a.x + b.x) / 2 + 40, y: (a.y + b.y) / 2 }, room.line);
      for (const key of ["x", "d"]) {
        await other.keyboard.press("ControlOrMeta+c");
        await expect(notice(other)).toHaveText(LINE);
        await other.keyboard.press(`ControlOrMeta+${key}`);
        await expect(notice(other)).toHaveText("View only");
      }
    }
    expect(await total(page, "connector")).toBe(1);
  } finally {
    await context.close();
  }
});
