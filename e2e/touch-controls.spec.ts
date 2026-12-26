import { expect, type Locator, type Page } from "@playwright/test";
import { openBoard, register, seedConnector, seedObject } from "./helpers";
import { board, screenOf, test, touch, zoomTo, type Point } from "./touch-helpers";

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

const BARS = [
  "note", "text", "shape", "line", "image", "stamp", "card", "frame", "table", "several", "locked",
] as const;
/** «mixed» is a sticker with a shape: their bar has the most in it. */
type BarKind = (typeof BARS)[number] | "mixed";
type Lang = "ru" | "en";
const WORDS = {
  ru: { image: "Изображение", section: "Раздел", apply: "Применить", many: "Выбрать несколько", done: "Готово", back: "Добавить оборот" },
  en: { image: "Image", section: "Section", apply: "Apply", many: "Select several", done: "Done", back: "Add back side" },
};
const pair = (kind: BarKind) => kind === "several" || kind === "mixed";

/** A small object of the kind, about 100×64 on the screen; the ids that are chosen, the object first. */
async function placed(page: Page, boardId: string, kind: BarKind): Promise<string[]> {
  const add = (input: Record<string, unknown>) => seedObject(page, boardId, { x: 0, y: 0, width: 200, height: 128, ...input });
  const update = async (id: string, patch: Record<string, unknown>) => {
    const done = await page.request.post(`/api/boards/${boardId}/commands`, {
      headers: { "Idempotency-Key": `bar-${id}` },
      data: { command: "board.item.update", input: { id, patch } },
    });
    expect(done.ok(), await done.text()).toBeTruthy();
  };
  if (kind === "line") {
    const from = await add({ type: "sticky_note", x: -110, width: 60, height: 60 });
    const to = await add({ type: "sticky_note", x: 110, width: 60, height: 60 });
    const line = await seedConnector(page, boardId, from, to);
    await update(line, { content: "Да" });
    return [line];
  }
  if (pair(kind)) {
    return [
      await add({ type: "sticky_note", x: -60, width: 100 }),
      await add({ type: kind === "mixed" ? "shape" : "sticky_note", x: 60, width: 100 }),
    ];
  }
  if (kind === "locked") {
    const id = await add({ type: "shape" });
    await update(id, { locked: true });
    return [id];
  }
  const type = { note: "sticky_note", table: "frame" }[kind as string] ?? kind;
  return [await add({ type, ...(kind === "text" ? { content: "Повестка" } : {}) })];
}

/** The kinds no command creates: an uploaded picture, and what comes with a file. */
async function made(page: Page, boardId: string, kind: "image" | "stamp" | "card", lang: Lang): Promise<string[]> {
  if (kind !== "image") {
    await page.evaluate((type) => (window as unknown as { __remo: { seedNote: (input: object) => void } }).__remo
      .seedNote({ id: "bar-object", type, x: 0, y: 0, width: 200, height: 128 }), kind);
    return ["bar-object"];
  }
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".tool-rail").getByRole("button", { name: WORDS[lang].image }).tap();
  await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
  const images = async () => (await board(page)).widgets.filter((entry) => entry.type === "image").map((entry) => entry.id);
  await expect.poll(async () => (await images()).length).toBe(1);
  const ids = await images();
  const sized = await page.request.post(`/api/boards/${boardId}/commands`, {
    headers: { "Idempotency-Key": `bar-${ids[0]}` },
    data: { command: "board.item.update", input: { id: ids[0], patch: { x: 0, y: 0, width: 200, height: 128 } } },
  });
  expect(sized.ok(), await sized.text()).toBeTruthy();
  return ids;
}

/** Turns the frame into a table with the object menu, as a person does. */
async function tabled(page: Page, id: string, lang: Lang) {
  const at = await screenOf(page, id);
  await page.touchscreen.tap(at.x, at.y);
  await page.locator("[data-object-menu]").first().tap();
  await page.getByRole("menuitem", { name: WORDS[lang].section, exact: true }).tap();
  await page.locator('[data-command="frame.toTable"]').tap();
  const apply = page.locator(".section-layout-card").getByRole("button", { name: WORDS[lang].apply, exact: true });
  await apply.or(page.locator(".table-headers")).first().waitFor();
  if (await apply.isVisible()) await apply.tap();
  await expect(page.locator(".table-headers")).toBeVisible();
}

const pan = (page: Page, by: Point) => page.evaluate(({ x, y }) => {
  document.querySelector(".layer.overlay")!.dispatchEvent(
    new WheelEvent("wheel", { deltaX: -x, deltaY: -y, bubbles: true, cancelable: true }));
}, by);

/** The chosen objects on the screen, and how much of them no bar covers. */
const covered = (page: Page, ids: string[]) => page.evaluate((ids) => {
  type Box = { id: string; x: number; y: number; width: number; height: number; start: string | null; end: string | null };
  const { camera, widgets } = (window as unknown as { __remo: { camera: Point & { zoom: number }; widgets: Box[] } }).__remo;
  const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
  const chosen = widgets.filter((entry) => ids.includes(entry.id));
  // A line lies between the notes it joins.
  const boxes = chosen.flatMap((entry) => (entry.start
    ? [{ x: 0, y: 0, width: 160, height: 28 }].map((box) => {
        const ends = widgets.filter(({ id }) => id === entry.start || id === entry.end);
        return { ...box, x: (ends[0]!.x + ends[1]!.x) / 2, y: (ends[0]!.y + ends[1]!.y) / 2 };
      })
    : [entry]));
  const left = Math.min(...boxes.map((box) => box.x - box.width / 2));
  const right = Math.max(...boxes.map((box) => box.x + box.width / 2));
  const top = Math.min(...boxes.map((box) => box.y - box.height / 2));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height / 2));
  const area = {
    left: rect.left + rect.width / 2 + (left - camera.x) * camera.zoom,
    top: rect.top + rect.height / 2 + (top - camera.y) * camera.zoom,
    width: (right - left) * camera.zoom,
    height: (bottom - top) * camera.zoom,
  };
  const bars = [...document.querySelectorAll(".sticky-bar, .sticker-sheet")]
    .filter((bar) => !bar.parentElement!.closest(".sticker-sheet")).map((bar) => bar.getBoundingClientRect());
  let open = 0;
  for (let row = 0; row < 20; row += 1) for (let column = 0; column < 20; column += 1) {
    const x = area.left + (area.width * (column + 0.5)) / 20;
    const y = area.top + (area.height * (row + 0.5)) / 20;
    if (!bars.some((bar) => x > bar.left && x < bar.right && y > bar.top && y < bar.bottom)) open += 1;
  }
  return { ...area, bars: bars.length, open: open / 400, canvas: { top: rect.top, right: rect.right } };
}, ids);

interface Screen {
  width: number;
  height: number;
}

/** A small object of the kind, chosen on this screen, and the places it can be moved to. */
async function chosen(page: Page, kind: BarKind, screen: Screen, lang: Lang = "ru") {
  await page.setViewportSize(SCREENS[0]!);
  const account = await register(page, "touch-controls");
  const own = kind === "image" || kind === "stamp" || kind === "card";
  let ids = own ? [] : await placed(page, account.boardId, kind);
  await openBoard(page, account.slug, { lang, template: "empty" });
  if (own) ids = await made(page, account.boardId, kind, lang);
  else await expect.poll(async () => (await board(page)).widgets.length).toBeGreaterThan(0);
  if (kind === "table") await tabled(page, ids[0]!, lang);
  await page.waitForTimeout(600);
  await page.setViewportSize(screen);
  await openBoard(page, account.slug, { lang });
  await expect.poll(async () => (await board(page)).widgets.length).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  await zoomTo(page, ids[0]!, 0.5);

  const first = await covered(page, ids);
  const rail = (await page.locator(".tool-rail").boundingBox())!;
  const hud = (await page.locator(".canvas-hud").boundingBox())!;
  const middle = { x: (rail.x + rail.width + screen.width - first.width) / 2, y: (first.canvas.top + hud.y - first.height) / 2 };
  const spots = {
    middle,
    top: { x: middle.x, y: first.canvas.top + 6 },
    bottom: { x: middle.x, y: hud.y - first.height - 6 },
    left: { x: rail.x + rail.width + 6, y: middle.y },
    right: { x: screen.width - first.width - 6, y: middle.y },
  };
  const go = async (to: Point) => {
    const now = await covered(page, ids);
    await pan(page, { x: to.x - now.left, y: to.y - now.top });
    await page.waitForTimeout(150);
  };
  await go(middle);
  const tap = async () => {
    const now = await covered(page, ids);
    const across = pair(kind) ? 0.2 : 0.5;
    await page.touchscreen.tap(now.left + now.width * across, now.top + now.height / 2);
  };
  await tap();
  if (pair(kind)) {
    await expect.poll(async () => (await board(page)).selectedIds.length).toBe(1);
    await page.locator("[data-object-menu]").first().tap();
    await page.getByRole("menuitem", { name: WORDS[lang].many, exact: true }).tap();
    const now = await covered(page, ids);
    await page.touchscreen.tap(now.left + now.width * 0.8, now.top + now.height / 2);
    await expect.poll(async () => (await board(page)).selectedIds.length).toBe(2);
    await page.getByRole("button", { name: WORDS[lang].done, exact: true }).tap();
  }
  await expect.poll(async () => (await board(page)).selectedIds.toSorted()).toEqual(ids.toSorted());
  return { ids, go, spots };
}

for (const screen of [SCREENS[5]!, SCREENS[3]!]) {
  for (const kind of BARS) {
    test(`the bar of a small ${kind} leaves it in sight and under the finger at ${screen.width}×${screen.height} (UX-134)`, async ({ page }) => {
      const { ids, go, spots } = await chosen(page, kind, screen);
      const hidden: string[] = [];
      for (const [name, spot] of Object.entries(spots)) {
        await go(spot);
        const now = await covered(page, ids);
        expect(now.bars, name).toBe(1);
        if (now.open < 1) hidden.push(`${name}: ${Math.round(now.open * 100)} % in sight`);
        // A line keeps to its notes, a locked object keeps its place, and a finger inside a
        // chosen table chooses cells.
        if (kind === "line" || kind === "locked" || kind === "table") continue;
        const x = async () => (await board(page)).widgets.find((entry) => entry.id === ids[0])!.x;
        const before = await x();
        const from = { x: now.left + now.width * (kind === "several" ? 0.2 : 0.5), y: now.top + now.height / 2 };
        await touch(page, [{ from, to: { x: from.x + (name === "right" ? -30 : 30), y: from.y } }]);
        await page.waitForTimeout(200);
        if (Math.abs((await x()) - before) < 30) hidden.push(`${name}: does not move`);
      }
      expect(hidden).toEqual([]);
      if (kind !== "image") return;
      // One more row while the object stays chosen: another language, another button.
      await go(spots.middle);
      const { open } = await covered(page, ids);
      await page.addStyleTag({ content: ".image-selection-bar { min-height: 150px; }" });
      await page.waitForTimeout(150);
      expect([open, (await covered(page, ids)).open]).toEqual([1, 1]);
    });
  }
}

/** Buttons of the bar that leave the screen, or that a finger misses 21 px from their middle. */
const outOfReach = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLElement>(".sticky-bar button, .sticker-sheet button")]
    .filter((button) => button.getClientRects().length > 0)
    .flatMap((button) => {
      const area = button.getBoundingClientRect();
      const x = area.left + area.width / 2;
      const y = area.top + area.height / 2;
      const hit = [[0, 0], [0, -21], [0, 21], [-21, 0], [21, 0]].every(([dx, dy]) =>
        button.contains(document.elementFromPoint(x + dx!, y + dy!)));
      return hit && area.left >= 0 && area.right <= innerWidth
        ? [] : [`${button.getAttribute("aria-label") ?? button.textContent}: ${Math.round(area.left)}–${Math.round(area.right)}`];
    }));

for (const lang of ["ru", "en"] as const) {
  for (const screen of [{ width: 320, height: 640 }, SCREENS[5]!, { width: 375, height: 667 }]) {
    test(`the sheet of a two-sided sticker keeps every button on the screen at ${screen.width}×${screen.height}, ${lang} (UX-145)`, async ({ page }) => {
      const { ids } = await chosen(page, "note", screen, lang);
      const sheet = page.locator(".sticker-sheet");
      await sheet.getByRole("button", { name: WORDS[lang].back }).tap();
      await page.keyboard.type("2");
      await page.keyboard.press("Escape");
      if ((await board(page)).selectedIds.length === 0) {
        const at = await screenOf(page, ids[0]!);
        await page.touchscreen.tap(at.x, at.y);
      }
      // The eye comes with the back side: it is the button that made the row too long.
      await expect(sheet.locator("[aria-pressed]").first()).toBeVisible();
      await page.waitForTimeout(300);
      expect(await outOfReach(page)).toEqual([]);
    });
  }

  const low = SCREENS[4]!;
  for (const [kind, screen] of [
    ...BARS.map((kind) => [kind, low] as const), ["mixed", low] as const, ["mixed", SCREENS[3]!] as const,
  ]) {
    test(`the bar of a ${kind} at a side edge keeps every button on the screen at ${screen.width}×${screen.height}, ${lang} (UX-145)`, async ({ page }) => {
      const { ids, go, spots } = await chosen(page, kind, screen, lang);
      for (const name of ["left", "right"] as const) {
        await go(spots[name]);
        expect((await covered(page, ids)).bars, name).toBe(1);
        expect(await outOfReach(page), name).toEqual([]);
      }
    });
  }
}
