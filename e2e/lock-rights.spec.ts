import { expect, test, type Locator, type Page } from "@playwright/test";
import { enableLink, freshBoard, openBoard, register, seedStableNote, selectKanbanCard, settleCamera } from "./helpers";
import { screenOf } from "./touch-helpers";

/**
 * What cannot be done does not look available (ADR-367).
 *
 * The menu, the panel, the bar, the search and the keys ask one rule in the command
 * registry, so each surface is checked on the same three cases: a locked object, a reader
 * and an object of a kind the command does not know.
 */

const LOCKED = "Locked — unlock it first";
const VIEW_ONLY = "View only";

interface Widget {
  id: string;
  type: string;
  text: string;
  style: Record<string, unknown> | null;
  start: string | null;
  end: string | null;
}
interface Probe {
  widgets: Widget[];
  selectedIds: string[];
  connectDraft: { fromId: string; targetId?: string } | null;
}

const widgets = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: Probe }).__remo.widgets);
const widget = async (page: Page, id: string) => (await widgets(page)).find((entry) => entry.id === id)!;
const selected = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: Probe }).__remo.selectedIds);
const drafting = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: Probe }).__remo.connectDraft?.fromId ?? null);
const row = (page: Page, id: string) => page.locator(`.context-menu [data-command="${id}"]`);
const notice = (page: Page) => page.locator(".canvas-notice");

async function pickObject(page: Page, id: string, modifiers: Array<"Shift"> = []) {
  await settleCamera(page);
  const at = await screenOf(page, id);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(at.x, at.y);
  for (const key of modifiers) await page.keyboard.up(key);
  await expect.poll(() => selected(page)).toContain(id);
}

async function lock(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await expect(page.locator(".badge-lock").first()).toBeVisible();
}

/** An empty room with one or two notes far enough apart for their bars and menus. */
async function room(page: Page, tag: string, notes = 1) {
  const account = await freshBoard(page, tag, { template: "empty" });
  await seedStableNote(page, { id: "note-a", x: -420, y: -100, text: "First" });
  if (notes > 1) await seedStableNote(page, { id: "note-b", x: 260, y: -100, text: "Second" });
  await settleCamera(page);
  return account;
}

/** Reach a control the way a keyboard does, so its tooltip opens. */
async function tabOnto(page: Page, control: Locator) {
  await control.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(control).toBeFocused();
}

async function submenu(page: Page, name: string) {
  await page.locator(".context-menu").getByRole("menuitem", { name, exact: true }).click();
}

test("a locked card keeps its text: the menu says why and runs nothing (UX-105)", async ({ page }) => {
  await freshBoard(page, "locked-card");
  const id = await selectKanbanCard(page);
  const before = (await widget(page, id)).text;
  await lock(page);

  await page.keyboard.press("Shift+F10");
  await expect(page.locator(".context-menu-note")).toHaveText(LOCKED);
  await expect(row(page, "editText")).toHaveAttribute("aria-disabled", "true");
  await submenuIfAvailable(page, "Text");
  const clear = row(page, "clearContent");
  if (await clear.count()) await clear.click({ force: true });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  expect((await widget(page, id)).text).toBe(before);
});

/** A submenu with nothing available in it does not open; an available one does. */
async function submenuIfAvailable(page: Page, name: string) {
  const item = page.locator(".context-menu").getByRole("menuitem", { name, exact: true });
  if ((await item.getAttribute("aria-disabled")) !== "true") await item.click();
}

test("a double click on what has no editor selects it and adds nothing (UX-077)", async ({ page }) => {
  await room(page, "dblclick");
  await pickObject(page, "note-a");
  await lock(page);
  const at = await screenOf(page, "note-a");
  await page.mouse.dblclick(at.x, at.y);
  await expect(notice(page)).toContainText(LOCKED);
  await page.keyboard.press("Enter");
  await expect(page.locator(".inline-editor")).toHaveCount(0);
  expect(await widgets(page)).toHaveLength(1);
  expect(await selected(page)).toEqual(["note-a"]);

  // The same object unlocked opens its text again.
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await expect(page.locator(".badge-lock")).toHaveCount(0);
  await page.mouse.dblclick(at.x, at.y);
  await expect(page.locator(".inline-editor")).toBeVisible();
  await page.keyboard.press("Escape");

  // A timer has no text: the double click selects it.
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await page.getByRole("button", { name: "10 min", exact: true }).click();
  await expect.poll(async () => (await widgets(page)).filter((entry) => entry.type === "timer").length).toBe(1);
  const timer = (await widgets(page)).find((entry) => entry.type === "timer")!.id;
  await settleCamera(page);
  const centre = await screenOf(page, timer);
  await page.mouse.dblclick(centre.x, centre.y);
  await page.keyboard.type("x");
  await expect(page.locator(".inline-editor")).toHaveCount(0);
  expect(await widgets(page)).toHaveLength(2);
  expect(await selected(page)).toEqual([timer]);

  // An empty place still takes a sticker (ADR-327).
  await page.keyboard.press("Escape");
  await page.mouse.dblclick(at.x, at.y + 230);
  await expect(page.locator(".inline-editor")).toBeVisible();
});

test("the panel of a locked object is off, says why and still unlocks (UX-079)", async ({ page }) => {
  await room(page, "locked-panel");
  await pickObject(page, "note-a");
  await lock(page);
  const before = (await widget(page, "note-a")).style;
  await page.keyboard.press("Alt+Enter");
  const panel = page.locator("aside.inspector");
  await expect(panel.locator(".inspector-refusal")).toHaveText(LOCKED);
  await expect(panel.locator(".prop-swatch").first()).toBeDisabled();
  for (const name of ["A+", "Right"]) {
    await expect(panel.getByRole("button", { name, exact: true }).first()).toBeDisabled();
  }
  await expect(panel.getByRole("combobox", { name: "Sticky note size" })).toBeDisabled();
  await panel.getByText("More settings", { exact: true }).click();
  await expect(panel.getByRole("button", { name: "Increase indent" })).toBeDisabled();
  await panel.getByText("Name and link").click();
  await expect(panel.getByRole("textbox", { name: "Name" })).toBeDisabled();

  // A refused icon keeps focus and says why; what the lock allows stays on.
  const actions = panel.locator(".selection-row");
  const remove = actions.getByRole("button", { name: /^Delete/ });
  await expect(remove).toHaveAttribute("aria-disabled", "true");
  await tabOnto(page, remove);
  await expect(page.getByRole("tooltip").filter({ hasText: LOCKED })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(actions.getByRole("button", { name: /^Duplicate/ })).not.toHaveAttribute("aria-disabled", "true");
  expect((await widget(page, "note-a")).style).toEqual(before);

  await panel.getByText("Pin in place", { exact: true }).click();
  await expect(page.locator(".badge-lock")).toHaveCount(0);
  await expect(panel.locator(".inspector-refusal")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "A+", exact: true })).toBeEnabled();
});

test("a reader's panel and search refuse every write with the reason (UX-079)", async ({ page, browser }) => {
  const account = await room(page, "reader-panel");
  await enableLink(page, account.boardId);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 900 } });
  const reader = await context.newPage();
  try {
    await reader.goto(`/r/${account.slug}?lang=en`);
    await reader.getByRole("button", { name: "Enter room", exact: true }).click();
    await expect.poll(async () => (await widgets(reader)).length).toBe(1);
    await pickObject(reader, "note-a");
    await reader.keyboard.press("Alt+Enter");
    const panel = reader.locator("aside.inspector");
    await panel.getByText("More settings", { exact: true }).click();
    const actions = panel.locator(".selection-row");
    for (const name of [/^Cut/, /^Duplicate/, /^Bring forward/, /^Lock/, /^Delete/]) {
      await expect(actions.getByRole("button", { name })).toHaveAttribute("aria-disabled", "true");
    }
    await expect(actions.getByRole("button", { name: /^Copy$/ })).not.toHaveAttribute("aria-disabled", "true");
    await tabOnto(reader, actions.getByRole("button", { name: /^Duplicate/ }));
    await expect(reader.getByRole("tooltip").filter({ hasText: VIEW_ONLY })).toBeVisible();
    await actions.getByRole("button", { name: "More actions" }).click();
    await expect(reader.getByRole("menuitem", { name: /^Nudge/ })).toHaveAttribute("aria-disabled", "true");
    await reader.keyboard.press("Escape");
    expect(await widgets(reader)).toHaveLength(1);

    await reader.locator("canvas.layer.overlay").focus();
    await reader.keyboard.press("ControlOrMeta+k");
    const search = reader.getByRole("dialog", { name: "Command search" });
    await search.getByRole("combobox").fill("duplicate");
    await expect(search.getByRole("option", { name: /Duplicate/ }).first()).toContainText(VIEW_ONLY);
  } finally {
    await context.close();
  }
});

test("Delete never offers to delete nothing (UX-086)", async ({ page }) => {
  await room(page, "locked-delete", 2);
  await pickObject(page, "note-a");
  await lock(page);
  const at = await screenOf(page, "note-a");
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(row(page, "delete")).toHaveAttribute("aria-disabled", "true");
  await expect(row(page, "delete")).toHaveAttribute("title", LOCKED);
  // Refused, it is as grey as its neighbours: the red of a live Delete would promise it.
  const ink = (id: string) => row(page, id).evaluate((node) => getComputedStyle(node).color);
  expect(await ink("delete")).toBe(await ink("editText"));
  await expect(row(page, "cut")).toBeDisabled();
  await expect(row(page, "lock")).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  await expect(notice(page)).toContainText(LOCKED);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // A mixed selection deletes what it may and counts only that.
  await pickObject(page, "note-b", ["Shift"]);
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toContainText("1");
  await page.getByRole("alertdialog").getByRole("button", { name: /^Delete/ }).click();
  await expect.poll(async () => (await widgets(page)).map((entry) => entry.id)).toEqual(["note-a"]);
});

test("a lock or a role that comes later stops an open menu and a waiting line (UX-086, UX-078)", async ({ page, browser }) => {
  const account = await room(page, "late-refusal", 2);
  const context = await browser.newContext({ locale: "en-US" });
  const other = await context.newPage();
  try {
    const { email } = await register(other, "late-editor");
    const { user } = (await (await other.request.get("/api/auth/me")).json()) as { user: { id: string } };
    const invited = await page.request.post(`/api/orgs/${account.orgId}/invitations`, { data: { email } });
    const { url } = (await invited.json()) as { url: string };
    const joined = await other.request.post("/api/invitations/accept", {
      data: { token: new URL(url).searchParams.get("invite") },
    });
    expect(joined.ok(), await joined.text()).toBeTruthy();
    const grant = async (role: "editor" | "viewer") => {
      const granted = await page.request.post(`/api/boards/${account.boardId}/grants`, {
        data: { subjectType: "user", subjectId: user.id, role },
      });
      expect(granted.ok(), await granted.text()).toBeTruthy();
    };
    await grant("editor");
    await openBoard(other, account.slug);
    await expect.poll(async () => (await widgets(other)).length).toBe(2);
    await settleCamera(other);
    await pickObject(other, "note-a");
    const at = await screenOf(other, "note-a");
    await other.mouse.click(at.x, at.y, { button: "right" });
    await expect(row(other, "delete")).toBeVisible();
    await pickObject(page, "note-a");
    await lock(page);
    await expect(other.locator(".badge-lock").first()).toBeVisible();
    await row(other, "delete").click();
    await expect(notice(other)).toBeVisible();
    await expect(other.getByRole("alertdialog")).toHaveCount(0);

    await pickObject(other, "note-b");
    await other.locator(".note-selection-bar").getByRole("button", { name: "Connect", exact: true }).click();
    await expect.poll(() => drafting(other)).toBe("note-b");
    await grant("viewer");
    await expect(other.locator(".rm-readonly")).toContainText(VIEW_ONLY);
    await expect.poll(() => drafting(other)).toBeNull();
    // The new role reconnects the room; the click needs its objects back.
    await expect.poll(async () => (await widgets(other)).length).toBe(2);
    await settleCamera(other);
    const target = await screenOf(other, "note-a");
    await other.mouse.click(target.x, target.y);
    expect((await widgets(other)).filter((entry) => entry.type === "connector")).toEqual([]);
  } finally {
    await context.close();
  }
});

test("keys 1–7 paint a card, one key is one undo step (UX-106)", async ({ page }) => {
  await freshBoard(page, "card-keys");
  const id = await selectKanbanCard(page);
  const fill = async () => (await widget(page, id)).style?.fillColor ?? null;
  const start = await fill();
  await page.locator("canvas.layer.overlay").focus();
  await page.keyboard.press("1");
  await expect.poll(fill).not.toBe(start);
  const first = await fill();
  await page.keyboard.press("4");
  await expect.poll(fill).not.toBe(first);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(fill).toBe(first);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(fill).toBe(start);

  await lock(page);
  await page.keyboard.press("4");
  await expect(notice(page)).toContainText(LOCKED);
  expect(await fill()).toBe(start);
});

test("«Edit text» in the panel's «More actions» opens the editor by mouse and by key (UX-071)", async ({ page }) => {
  await freshBoard(page, "panel-edit");
  const panel = page.locator("aside.inspector");
  const editor = page.locator(".inline-editor");
  const editFromPanel = async (way: "mouse" | "key") => {
    const fold = panel.locator("details.properties-more");
    if (!(await fold.evaluate((node: HTMLDetailsElement) => node.open))) await fold.locator("> summary").click();
    await panel.getByRole("button", { name: "More actions" }).click();
    const item = page.locator(".anchored-menu").getByRole("menuitem", { name: "Edit text" });
    if (way === "mouse") await item.click();
    else {
      await expect(item).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(editor).toBeVisible();
    // The menu gives its focus back late; the editor must still be there after that.
    await page.waitForTimeout(400);
    await expect(editor).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
  };
  await selectKanbanCard(page);
  await editFromPanel("mouse");
  await editFromPanel("key");
});

test("«Connect» on the bar joins the note to the next object clicked (UX-078)", async ({ page }) => {
  await room(page, "bar-connect", 2);
  const bar = page.getByRole("toolbar", { name: "Object properties", exact: true });
  const lines = async () => (await widgets(page)).filter((entry) => entry.type === "connector");
  await pickObject(page, "note-a");
  await bar.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(() => drafting(page)).toBe("note-a");
  await page.keyboard.press("Escape");
  await expect.poll(() => drafting(page)).toBeNull();
  expect(await lines()).toHaveLength(0);

  await pickObject(page, "note-a");
  await bar.getByRole("button", { name: "Connect", exact: true }).click();
  const target = await screenOf(page, "note-b");
  await page.mouse.move(target.x - 60, target.y, { steps: 4 });
  await page.mouse.click(target.x, target.y);
  await expect.poll(async () => (await lines()).map((line) => [line.start, line.end])).toEqual([["note-a", "note-b"]]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(lines).toHaveLength(0);
});

test("a menu offers no style and no text to pictures (UX-097)", async ({ page }) => {
  await room(page, "picture-menu");
  const png = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 320;
    canvas.getContext("2d")!.fillRect(0, 0, 480, 320);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Image" }).click();
  await (await choosing).setFiles({ name: "p.png", mimeType: "image/png", buffer: Buffer.from(png) });
  const images = async () => (await widgets(page)).filter((entry) => entry.type === "image").map((entry) => entry.id);
  await expect.poll(images).toHaveLength(1);
  // The object may arrive before the answer to its upload; until then the placeholder covers it.
  await expect(page.locator(".image-slot")).toHaveCount(0);
  const top = page.locator(".context-menu").first();
  const picture = (await images())[0]!;
  const openMenu = async () => {
    const at = await screenOf(page, picture);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await expect(row(page, "delete")).toBeVisible();
  };
  await openMenu();
  await expect(top.getByRole("menuitem", { name: "Style", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A copy lands beside the first: move it aside, then take both.
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(images).toHaveLength(2);
  const pictures = await images();
  const start = await screenOf(page, pictures.find((id) => id !== picture)!);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 170, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await pickObject(page, pictures[0]!);
  await pickObject(page, pictures[1]!, ["Shift"]);
  await openMenu();
  expect([...(await selected(page))].sort()).toEqual([...pictures].sort());
  await expect(top.getByRole("menuitem", { name: "Text", exact: true })).toHaveCount(0);
  await expect(top.getByRole("menuitem", { name: "Style", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A note still has both.
  await pickObject(page, "note-a");
  await page.keyboard.press("Shift+F10");
  await submenu(page, "Style");
  await expect(row(page, "copyStyle")).toBeVisible();
  await expect(row(page, "pasteStyle")).toHaveAttribute("title", "Copy a style first");
});
