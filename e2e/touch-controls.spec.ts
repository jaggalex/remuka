import { expect, type Locator, type Page } from "@playwright/test";
import { openBoard, register, seedConnector, seedObject } from "./helpers";
import { board, screenOf, test, zoomTo, type Point } from "./touch-helpers";

/** 44 px controls around a selected object on a touch screen (ADR-365 §7, UX-145). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 712, height: 1138 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];

async function select(page: Page, screen: { width: number; height: number }, type = "sticky_note") {
  await page.setViewportSize(screen);
  const account = await register(page, "touch-controls");
  const id = await seedObject(page, account.boardId, {
    type, x: 0, y: 0, width: 200, height: 200, content: "Повестка",
  });
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await page.waitForTimeout(400);
  const at = await screenOf(page, id);
  await page.touchscreen.tap(at.x, at.y);
  await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
  return id;
}

/** Controls a finger misses 21 px above, below, left or right of the middle. */
async function small(targets: Locator, across = true) {
  await expect(targets.first()).toBeVisible();
  const found: string[] = [];
  for (const target of await targets.all()) {
    if (!(await target.isVisible())) continue;
    await target.scrollIntoViewIfNeeded();
    const missed = await target.evaluate((node, across) => {
      const area = node.getBoundingClientRect();
      const x = area.left + area.width / 2;
      const y = area.top + area.height / 2;
      const steps = across ? [[0, -21], [0, 21], [-21, 0], [21, 0]] : [[0, -21], [0, 21]];
      const misses = steps.filter(([dx, dy]) => {
        const hit = document.elementFromPoint(x + dx!, y + dy!);
        return !hit || !(node === hit || node.contains(hit));
      });
      return misses.length ? `${node.getAttribute("aria-label") ?? node.textContent}: ${area.width}×${area.height}` : null;
    }, across);
    if (missed) found.push(missed);
  }
  return found;
}

for (const screen of SCREENS) {
  test(`the sheet, the bar and the object menu take a finger at ${screen.width}×${screen.height} (UX-145)`, async ({ page }) => {
    await select(page, screen);
    const strip = page.locator(".sticker-sheet, .sticky-bar").first();
    expect(await small(strip.getByRole("button"))).toEqual([]);
    const sheet = page.locator(".sticker-sheet");
    if (await sheet.isVisible()) {
      const box = (await sheet.boundingBox())!;
      expect(box.height, "not higher than it was with rows of 28 px").toBeLessThanOrEqual(125);
      expect(await sheet.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }

    await page.locator("[data-object-menu]").first().tap();
    const menu = page.locator(".context-menu").first();
    expect(await small(menu.locator(".context-menu-item, .rm-iconbtn, .context-menu-swatch"))).toEqual([]);
    const area = (await menu.boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(0);
    expect(area.x + area.width).toBeLessThanOrEqual(screen.width);
    expect(area.y + area.height).toBeLessThanOrEqual(screen.height);
    if (screen.height <= 640) expect(area.height, "rows of 36 px took 479 px").toBeLessThanOrEqual(480);
    expect(await menu.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

    await page.getByRole("menuitem", { name: "Цвет", exact: true }).tap();
    expect(await small(page.locator(".context-menu-swatch"))).toEqual([]);
    const colours = (await page.locator(".context-menu").last().boundingBox())!;
    expect(colours.x).toBeGreaterThanOrEqual(0);
    expect(colours.x + colours.width).toBeLessThanOrEqual(screen.width);
  });
}

for (const screen of [SCREENS[0]!, SCREENS[5]!]) {
  for (const type of ["shape", "text"]) test(`the bar of a ${type} takes a finger and keeps its words at ${screen.width}×${screen.height} (UX-145)`, async ({ page }) => {
    const id = await select(page, screen, type);
    const bar = page.locator(".sticky-bar");
    const area = (await bar.boundingBox())!;
    expect(area.x + area.width).toBeLessThanOrEqual(screen.width);
    const object = await screenOf(page, id);
    expect(object.x > area.x && object.x < area.x + area.width && object.y > area.y && object.y < area.y + area.height, "the bar covers the object").toBe(false);
    expect(await small(bar.getByRole("button"))).toEqual([]);
    const cut = await bar.locator(".rm-btn-label").evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent));
    expect(cut).toEqual([]);
  });
}

for (const type of ["shape", "text", "line"]) {
  test(`the bar of a ${type} at the right edge stays on the screen (UX-145)`, async ({ page }) => {
    await page.setViewportSize(SCREENS[2]!);
    const account = await register(page, "touch-controls");
    const seed = (x: number) => seedObject(page, account.boardId, {
      type: type === "text" ? "text" : "shape", x, y: 0, width: 120, height: 60, content: "Да",
    });
    await seed(-900);
    const from = await seed(-60);
    const to = await seed(120);
    if (type === "line") await seedConnector(page, account.boardId, from, to);
    await openBoard(page, account.slug, { lang: "ru" });
    await expect.poll(async () => (await board(page)).widgets.length).toBe(type === "line" ? 4 : 3);
    await page.waitForTimeout(400);
    const start = await screenOf(page, from);
    const at = await screenOf(page, to);
    await page.touchscreen.tap(type === "line" ? (start.x + at.x) / 2 : at.x, at.y);
    const area = (await page.locator(".sticky-bar").boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(0);
    expect(area.x + area.width).toBeLessThanOrEqual(SCREENS[2]!.width);
  });
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const KINDS = ["note", "shape", "text", "line", "frame", "table", "card", "kanban", "image", "several"] as const;

const cardOf = (page: Page, id: string) => page.evaluate((id) => {
  type Placement = { cardId: string; x: number; y: number };
  const { camera, layouts } = (window as unknown as { __remo: {
    camera: Point & { zoom: number }; layouts: { placements: Placement[] }[];
  } }).__remo;
  const card = layouts.flatMap((entry) => entry.placements).find((entry) => entry.cardId === id)!;
  const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2 + (card.x - camera.x) * camera.zoom,
    y: rect.top + rect.height / 2 + (card.y - camera.y) * camera.zoom,
  };
}, id);

/** A room with one object of the kind, chosen, and its Properties open. */
async function properties(page: Page, kind: (typeof KINDS)[number]) {
  const account = await register(page, "touch-controls");
  const add = (input: Record<string, unknown>) => seedObject(page, account.boardId, { x: 0, y: 0, width: 160, height: 160, ...input });
  if (kind === "note") await add({ type: "sticky_note", content: "Повестка" });
  if (kind === "shape") await add({ type: "shape" });
  if (kind === "text") await add({ type: "text", width: 240, height: 60, content: "Повестка" });
  if (kind === "frame") await add({ type: "frame", width: 640, height: 420, title: "Раздел" });
  if (kind === "several") {
    await add({ type: "sticky_note" });
    await add({ type: "sticky_note", y: 240 });
  }
  if (kind === "line") {
    const from = await add({ type: "sticky_note", x: -240 });
    const to = await add({ type: "sticky_note", x: 240 });
    const line = await seedConnector(page, account.boardId, from, to);
    const named = await page.request.post(`/api/boards/${account.boardId}/commands`, {
      headers: { "Idempotency-Key": `label-${line}` },
      data: { command: "board.item.update", input: { id: line, patch: { content: "Да" } } },
    });
    expect(named.ok(), await named.text()).toBeTruthy();
  }
  // The rail puts an object where a wide screen has room for it.
  const screen = page.viewportSize()!;
  await page.setViewportSize(SCREENS[0]!);
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  const rail = page.locator(".tool-rail");
  if (kind === "image") {
    const chooser = page.waitForEvent("filechooser");
    await rail.getByRole("button", { name: "Изображение" }).tap();
    await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
  }
  if (kind === "table" || kind === "card" || kind === "kanban") {
    const name = kind === "table" ? "Таблица" : "Канбан";
    await rail.getByRole("button", { name: "Ещё", exact: true }).tap();
    await page.getByRole("menuitem", { name, exact: true }).tap();
  }
  // Not the first column: on a phone the rail covers it.
  if (kind === "card") await page.locator(".kanban-add-card").nth(2).tap();
  const type = { note: "sticky_note", several: "sticky_note", line: "connector", table: "frame" }[kind as string] ?? kind;
  const ids = async () => (await board(page)).widgets.filter((entry) => entry.type === type).map((entry) => entry.id);
  await expect.poll(async () => (await ids()).length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  await page.setViewportSize(screen);
  if (kind === "kanban") {
    // A new one is chosen already, and on a phone its own part lies under the rail.
    await expect.poll(async () => (await board(page)).selectedIds).toEqual(await ids());
  } else {
    await openBoard(page, account.slug, { lang: "ru" });
    await expect.poll(async () => (await ids()).length).toBeGreaterThan(0);
    await page.waitForTimeout(400);
    const [id] = await ids();
    await zoomTo(page, id!, 0.5);
    // A card stands where its kanban puts it.
    const at = kind === "card" ? await cardOf(page, id!) : await screenOf(page, id!);
    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
  }
  if (kind === "several") {
    await page.locator("[data-object-menu]").first().tap();
    await page.getByRole("menuitem", { name: "Выбрать несколько", exact: true }).tap();
    const other = await screenOf(page, (await ids())[1]!);
    await page.touchscreen.tap(other.x, other.y);
    await expect.poll(async () => (await board(page)).selectedIds.length).toBe(2);
    await page.getByRole("button", { name: "Готово", exact: true }).tap();
  }
  await page.waitForTimeout(400);
  await page.locator("[data-object-menu]").first().tap();
  await page.getByRole("menuitem", { name: /^Свойства/ }).tap();
  const panel = page.locator(".inspector");
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400);
  return panel;
}

const unfold = async (panel: Locator) => {
  await panel.evaluate((node) => {
    for (const fold of node.querySelectorAll("details")) fold.open = true;
  });
  await panel.page().waitForTimeout(100);
};

for (const screen of [SCREENS[0]!, SCREENS[5]!]) {
  for (const kind of KINDS) {
    test(`every control in the properties of a ${kind} takes a finger at ${screen.width}×${screen.height} (UX-145)`, async ({ page }) => {
      await page.setViewportSize(screen);
      const panel = await properties(page, kind);
      await unfold(panel);
      if (kind === "note") {
        // A tag and a link bring rows of their own.
        await panel.locator(".tag-add input").fill("Срочно");
        await panel.locator(".tag-add button").tap();
        await panel.locator('input[type="url"]').fill("https://example.com/");
        await panel.locator(".link-row button").first().tap();
        await expect(panel.locator(".tag-row")).toHaveCount(1);
        await expect(panel.locator(".link-current")).toBeVisible();
      }
      if (kind === "table") {
        // A chosen column and an open colour bring theirs.
        await panel.locator(".section-axis-row").first().tap();
        await expect(panel.locator(".section-axis-detail")).toBeVisible();
        await panel.locator(".section-fill-row").first().tap();
        await expect(panel.locator(".cw-swatch").first()).toBeVisible();
      }
      // A checkbox is the label with its words; the input inside it is not painted.
      const targets = panel.locator(
        'button, a[href], summary, select, textarea, .rm-check, .rm-switch, .rm-segment, input:not([type="checkbox"], [type="radio"])');
      expect(await targets.count()).toBeGreaterThan(4);
      expect(await small(targets)).toEqual([]);
      // "Clear formatting" is cut at the width every button of the product has at most.
      const cut = await panel.locator(".rm-btn").evaluateAll((buttons) => buttons.filter((button) => {
        const label = button.querySelector(".rm-btn-label");
        return label && label.scrollWidth > label.clientWidth && button.clientWidth + 8 < parseFloat(getComputedStyle(button).maxWidth);
      }).map((button) => button.textContent));
      expect(cut, "words are not cut").toEqual([]);
      const wide = await panel.evaluate((node) => [node, ...node.querySelectorAll("*")]
        .filter((entry) => entry.scrollWidth > entry.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(entry).overflowX))
        .map((entry) => entry.className));
      expect(wide, "nothing scrolls sideways").toEqual([]);
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    });
  }
}
