import { expect, type Page } from "@playwright/test";
import { enableLink, openBoard, register, seedNote, seedObject } from "./helpers";
import { surfaceViolations } from "./invariants";
import { board, screenOf, test, touch, zoomTo } from "./touch-helpers";

/**
 * The layers along the edges of a small or a touch screen (ADR-366): the rail, the zoom
 * panel, the bottom sheet, the voting line, the properties panel and the vote counters.
 */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const PHONES = [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 667, height: 375 }];
const TABLETS = [{ width: 712, height: 1138 }, { width: 820, height: 1180 }, { width: 1180, height: 820 }];
/** 390×844 and 712×1138 lay out as 360×640 and 820×1180 do; the tests below open them. */
const SCREENS = [PHONES[0]!, PHONES[2]!, PHONES[3]!, TABLETS[1]!, TABLETS[2]!];
const TITLE = "Ретроспектива_квартального планирования команды разработки и продаж";
const LAYERS = [".topbar", ".tool-rail-panel", ".canvas-hud", ".sticker-sheet", ".vote-board-bar", ".canvas-hint", "aside.inspector"];

type Screen = (typeof SCREENS)[number];
const nameOf = (screen: Screen) => `${screen.width}×${screen.height}`;

async function room(page: Page, screen: Screen, notes = 1, lang: "ru" | "en" = "ru") {
  await page.setViewportSize(screen);
  const account = await register(page, "narrow", { title: TITLE });
  const ids: string[] = [];
  for (let at = 0; at < notes; at += 1) {
    ids.push(await seedNote(page, account.boardId, { x: at * 170, y: 0 }, undefined, `Идея ${at + 1}`));
  }
  await openBoard(page, account.slug, { lang, template: "empty" });
  if (notes) await expect.poll(async () => (await board(page)).widgets.length).toBe(notes);
  await settled(page);
  return { ...account, ids };
}

/** The layers are measured on the frame after a change. */
const settled = (page: Page) => page.waitForTimeout(350);

async function vote(page: Page, boardId: string, objectIds: string[]) {
  const made = await page.request.post(`/api/boards/${boardId}/vote-sessions`, {
    data: { objectIds, votesPerSubject: 3, minutes: 10, anonymous: true },
  });
  expect(made.status(), await made.text()).toBe(201);
  await expect(page.locator(".vote-board-bar")).toBeVisible();
  await settled(page);
}

/** Pairs of layers that lie on each other, and layers that leave the screen. */
const collisions = (page: Page) =>
  page.evaluate((selectors) => {
    const boxes = selectors.flatMap((selector) => {
      const element = document.querySelector(selector);
      if (!element || !element.getClientRects().length || getComputedStyle(element).visibility === "hidden") return [];
      return [{ selector, box: element.getBoundingClientRect() }];
    });
    const bad: string[] = [];
    boxes.forEach(({ selector, box }, at) => {
      if (box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5) bad.push(`${selector} is off the screen`);
      for (const other of boxes.slice(at + 1)) {
        const width = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
        const height = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
        if (width > 1 && height > 1) bad.push(`${selector} and ${other.selector} by ${Math.round(width)}×${Math.round(height)}`);
      }
    });
    return bad;
  }, LAYERS);

/** Rail buttons a finger cannot press, after scrolling the list; undo and redo never scroll. */
const railOutOfReach = (page: Page) =>
  page.evaluate(() => {
    const pressed = (button: Element) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return Boolean(hit && button.contains(hit));
    };
    const bad = [...document.querySelectorAll(".tool-history-button")].filter((button) => !pressed(button));
    const list = document.querySelector(".tool-rail-tools") ?? document.querySelector(".tool-rail-panel")!;
    for (const button of list.querySelectorAll(".tool-rail-button")) {
      button.scrollIntoView({ block: "nearest" });
      if (!pressed(button)) bad.push(button);
    }
    list.scrollTop = 0;
    return bad.map((button) => button.getAttribute("aria-label"));
  });

/** What lies at the centre of an object. */
const atObject = async (page: Page, id: string) => {
  const point = await screenOf(page, id);
  return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? "off the screen", point);
};

const select = async (page: Page, id: string) => {
  const point = await screenOf(page, id);
  await page.touchscreen.tap(point.x, point.y);
  await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
  await settled(page);
};

for (const screen of SCREENS) {
  test(`every rail tool is in reach and undo stays on the screen at ${nameOf(screen)} (UX-143)`, async ({ page }) => {
    const { ids } = await room(page, screen);
    expect(await railOutOfReach(page)).toEqual([]);
    expect(await collisions(page)).toEqual([]);

    const more = page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true });
    await more.tap();
    const flyout = page.locator(".tool-rail .rm-popover");
    await expect(flyout).toBeVisible();
    await settled(page);
    const box = (await flyout.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
    expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
    expect(await surfaceViolations(page, "rail flyout", ".tool-rail .rm-popover")).toEqual([]);
    for (const row of await flyout.getByRole("menuitem").all()) await row.tap({ trial: true });
    await page.keyboard.press("Escape");

    await select(page, ids[0]!);
    expect(await railOutOfReach(page), "with a selected note").toEqual([]);
  });

  test(`the sheet, the zoom panel and the voting line stand apart at ${nameOf(screen)} (UX-148, UX-131)`, async ({ page }) => {
    const { boardId, ids } = await room(page, screen, 2);
    await vote(page, boardId, ids);
    expect(await collisions(page), "voting").toEqual([]);
    await page.locator(".vote-board-bar").tap({ trial: true });
    await select(page, ids[0]!);
    if (screen.width <= 900) await expect(page.locator(".sticker-sheet")).toBeVisible();
    expect(await collisions(page), "voting with a sheet").toEqual([]);
    for (const button of await page.locator(".canvas-hud button:enabled").all()) await button.tap({ trial: true });
  });

  test(`a new object lands clear of the rail and the panels at ${nameOf(screen)} (UX-139)`, async ({ page }) => {
    await room(page, screen, 0);
    for (const name of ["Фигура", "Стикер", "Фигура"]) {
      const before = (await board(page)).widgets.length;
      await page.locator(".tool-rail").getByRole("button", { name, exact: true }).tap();
      // The rail waits 400 ms for a second press before it takes the tool.
      await page.waitForTimeout(500);
      // A shape waits for its place: a tap without a drag gives the default one (ADR-271).
      if ((await board(page)).widgets.length === before) {
        await page.touchscreen.tap(screen.width - 24, 110);
      } else {
        // An empty note goes away with its editor.
        await page.keyboard.type("Идея");
      }
      await expect.poll(async () => (await board(page)).widgets.length, name).toBe(before + 1);
      await page.keyboard.press("Escape");
      await settled(page);
    }
    const covered = await page.evaluate(() => {
      const { camera, widgets } = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number };
        widgets: { type: string; x: number; y: number; width: number; height: number }[] } }).__remo;
      const canvas = document.querySelector(".layer.overlay")!.getBoundingClientRect();
      const panels = [".tool-rail-panel", ".canvas-hud"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
      return widgets.flatMap((widget) => {
        const x = canvas.left + canvas.width / 2 + (widget.x - widget.width / 2 - camera.x) * camera.zoom;
        const y = canvas.top + canvas.height / 2 + (widget.y - widget.height / 2 - camera.y) * camera.zoom;
        const right = x + widget.width * camera.zoom, bottom = y + widget.height * camera.zoom;
        const under = panels.some((panel) => x < panel.right && right > panel.left && y < panel.bottom && bottom > panel.top);
        return under || x < canvas.left || right > canvas.right || y < canvas.top || bottom > canvas.bottom ? [`${widget.type} at ${Math.round(x)},${Math.round(y)}`] : [];
      });
    });
    expect(covered).toEqual([]);
  });

  test(`properties leave the object and undo in sight, under the header menus, at ${nameOf(screen)} (UX-146, UX-138)`, async ({ page }) => {
    const { ids } = await room(page, screen, 2);
    await select(page, ids[1]!);
    await page.keyboard.press("Alt+Enter");
    const panel = page.locator("aside.inspector");
    await expect(panel).toBeVisible();
    await settled(page);
    expect(await atObject(page, ids[1]!)).toContain("layer");
    expect(await collisions(page)).toEqual([]);
    expect(await railOutOfReach(page)).toEqual([]);
    expect(await surfaceViolations(page, "properties", "aside.inspector")).toEqual([]);

    // A change is seen on the object and taken back without closing the panel.
    const undo = page.locator(".tool-rail").getByRole("button", { name: /^Отменить/ });
    await expect(undo).toBeDisabled();
    await panel.locator(".inspector-body button[data-hex], .inspector-body .tool-swatch, .inspector-body button").nth(3).tap();
    await expect(undo).toBeEnabled();
    await undo.tap();
    await expect(undo).toBeDisabled();
    await expect(panel).toBeVisible();

    for (const trigger of [".account-button", ".people-trigger", ".board-title-button", ".run-trigger"]) {
      await page.locator(trigger).tap();
      const menu = page.locator(".topbar .rm-popover, .topbar .rm-menu").first();
      await expect(menu, trigger).toBeVisible();
      await page.waitForTimeout(250);
      const buried = await menu.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [0.15, 0.5, 0.85].flatMap((x) => [0.1, 0.5, 0.9].map((y) => [box.left + box.width * x, box.top + box.height * y] as const))
          .filter(([x, y]) => !element.contains(document.elementFromPoint(x, y))).length;
      });
      expect(buried, `${trigger} opens over the panel`).toBe(0);
      await page.locator(trigger).tap();
      await expect(menu).toHaveCount(0);
    }
  });
}

/** Points of the properties panel that something else takes, and how far it scrolls sideways. */
const panelTrouble = (page: Page) =>
  page.locator("aside.inspector").evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const over = new Set<string>();
    for (let x = box.left + 6; x < box.right; x += 12) {
      for (let y = box.top + 6; y < box.bottom; y += 12) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !panel.contains(hit)) over.add(String(hit.className));
      }
    }
    const wide = [panel, ...panel.querySelectorAll("*")].filter((element) =>
      element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX));
    return [...over, ...wide.map((element) => `${element.className} is ${element.scrollWidth} in ${element.clientWidth}`)];
  });

for (const screen of [...SCREENS, { width: 640, height: 360 }]) {
  test(`properties are clear of the empty room's start and do not scroll sideways at ${nameOf(screen)}`, async ({ page }) => {
    const { boardId } = await room(page, screen, 0);
    await expect(page.locator(".empty-board")).toBeVisible();
    await page.locator(".board-title-button").tap();
    // «Свойства и порядок» goes first, the panel itself after it.
    await page.getByRole("menuitem", { name: /^Свойства/ }).first().tap();
    const panelItem = page.getByRole("menuitem", { name: "Свойства", exact: true });
    if (await panelItem.isVisible()) await panelItem.tap();
    await expect(page.locator("aside.inspector")).toBeVisible();
    await settled(page);
    expect(await panelTrouble(page)).toEqual([]);
    // The first way in stays in reach on what is left of the canvas.
    const first = page.locator(".empty-card").first();
    await expect(first).toBeInViewport({ ratio: 0.2 });
    await first.scrollIntoViewIfNeeded();
    await first.tap({ trial: true });

    const id = await seedNote(page, boardId, { x: 0, y: 0 }, undefined, "Идея");
    await expect(page.locator(".empty-board")).toHaveCount(0);
    await settled(page);
    const at = await screenOf(page, id);
    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([id]);
    await settled(page);
    expect(await panelTrouble(page), "with a selected note").toEqual([]);
    if (screen.width !== 640) return;
    // The narrowest column, with the controls of the other kinds.
    for (const type of ["shape", "text", "frame"] as const) {
      const other = await seedObject(page, boardId, { type, x: 0, y: 0, width: 300, height: 260, z: 9000 });
      await expect.poll(async () => (await board(page)).widgets.some((widget) => widget.id === other)).toBe(true);
      await page.touchscreen.tap(at.x, at.y + (type === "frame" ? -30 : 0));
      await settled(page);
      expect(await panelTrouble(page), `with a selected ${type}`).toEqual([]);
    }
  });
}

test("an on-screen keyboard leaves the rail with undo above it (UX-143)", async ({ page }) => {
  await room(page, PHONES[1]!);
  // No browser of the harness has a keyboard: the page is told what the visual viewport reports.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: innerHeight - 336 });
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  await settled(page);
  const bottom = await page.locator(".tool-rail-panel").evaluate((rail) => rail.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(844 - 336);
  expect(await railOutOfReach(page)).toEqual([]);
});

test("turning the phone places the layers again", async ({ page }) => {
  await room(page, PHONES[1]!);
  for (const screen of [PHONES[2]!, PHONES[1]!]) {
    await page.setViewportSize(screen);
    await settled(page);
    expect(await collisions(page), nameOf(screen)).toEqual([]);
    expect(await railOutOfReach(page), nameOf(screen)).toEqual([]);
  }
});

/** The sheet of a sticker with words on both sides: the eye is one button more in its row. */
async function twoSided(page: Page, screen: Screen, lang: "ru" | "en" = "ru") {
  const { ids: [id] } = await room(page, screen, 1, lang);
  await select(page, id!);
  const sheet = page.locator(".sticker-sheet");
  await sheet.getByRole("button", { name: lang === "ru" ? "Добавить оборот" : "Add back side" }).tap();
  await page.keyboard.type("2");
  await page.keyboard.press("Escape");
  await settled(page);
  if ((await board(page)).selectedIds.length === 0) await select(page, id!);
  await expect(sheet.locator("[aria-pressed]").first()).toBeVisible();
  await settled(page);
  return { id: id!, sheet };
}

for (const width of [390, 430]) {
  for (const lang of ["ru", "en"] as const) {
    test(`the buttons of a two-sided sticker are one row of 44 px at ${width} px, ${lang} (UX-148)`, async ({ page }) => {
      const { sheet } = await twoSided(page, { width, height: 844 }, lang);
      const boxes = await sheet.locator(".sticker-sheet-controls button").evaluateAll((buttons) => buttons.map((button) => {
        const { left, right, top, width: wide, height } = button.getBoundingClientRect();
        return { left, right, top: Math.round(top), wide, height };
      }));
      expect(boxes.length).toBe(7);
      expect(new Set(boxes.map((box) => box.top)).size, "one row").toBe(1);
      expect(Math.min(...boxes.flatMap((box) => [box.wide, box.height]))).toBeGreaterThanOrEqual(44);
      expect(boxes.every((box, at) => box.left >= (boxes[at - 1]?.right ?? 0) && box.right <= width)).toBe(true);
    });
  }
}

test("a sheet at the top leaves the rail and a new object below it (UX-139, UX-143)", async ({ page }) => {
  const { id, sheet } = await twoSided(page, PHONES[0]!);
  // An object that fits the free part: one larger than it is centred there.
  for (let step = 0; step < 4; step += 1) await page.locator(".canvas-hud").getByRole("button", { name: "Отдалить" }).tap();
  await settled(page);
  // Down to the edge where the sheet stood: the sheet goes to the top.
  const from = { x: 340, y: 200 };
  const note = await screenOf(page, id);
  await touch(page, [{ from, to: { x: from.x, y: from.y + (PHONES[0]!.height - 110 - note.y) } }]);
  await settled(page);
  await expect(sheet).toHaveAttribute("data-raised", "");
  const low = (await sheet.boundingBox())!;
  const choose = page.locator(".tool-rail").getByRole("button", { name: /^Выбор/ }).first();
  await expect.poll(async () => (await choose.boundingBox())!.y).toBeGreaterThanOrEqual(low.y + low.height);
  await choose.tap({ trial: true });
  expect(await collisions(page)).toEqual([]);

  await page.locator(".tool-rail").getByRole("button", { name: "Стикер", exact: true }).tap();
  await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
  const { camera, widgets } = await board(page);
  const made = widgets.find((widget) => widget.id !== id)!;
  const middle = await screenOf(page, made.id);
  expect(middle.y - (made.height / 2) * camera.zoom).toBeGreaterThanOrEqual(low.y + low.height);
});

test("the zoom panel comes down when the sheet moves to the top at the same size (UX-148)", async ({ page }) => {
  const { ids: [id] } = await room(page, PHONES[1]!);
  const bottom = async () => {
    const box = (await page.locator(".canvas-hud").boundingBox())!;
    return box.y + box.height;
  };
  const alone = await bottom();
  await select(page, id!);
  const sheet = page.locator(".sticker-sheet");
  await expect(sheet).toBeVisible();
  await expect.poll(bottom).toBeLessThan(alone - 40);
  const lifted = await bottom();
  await settled(page);
  const size = await sheet.evaluate((element: HTMLElement) => {
    const before = element.offsetHeight;
    element.style.bottom = "auto";
    element.style.top = "8px";
    return { before, after: element.offsetHeight };
  });
  expect(size.after, "no resize to notice").toBe(size.before);
  await expect.poll(bottom).toBeCloseTo(alone, 0);
  await sheet.evaluate((element: HTMLElement) => { element.style.bottom = ""; element.style.top = ""; });
  await expect.poll(bottom).toBeCloseTo(lifted, 0);
});

test("the zoom panel makes way for the sheet only after the tap has clicked", async ({ page }) => {
  // A click comes some milliseconds after the finger is up: a panel that moved under it by
  // then would take it. Here the page never hears of the click, as if it were still on its
  // way, and the wait is measured: a lost race would show only now and then.
  await page.addInitScript(() => addEventListener("click", (event) => {
    if ((event.target as Element).closest(".layer")) event.stopImmediatePropagation();
  }, true));
  const { ids } = await room(page, PHONES[1]!);
  await page.evaluate(() => {
    const panel = document.querySelector(".canvas-hud")!;
    const top = panel.getBoundingClientRect().top;
    addEventListener("pointerup", () => {
      const up = performance.now();
      const look = () => {
        if (panel.getBoundingClientRect().top === top) requestAnimationFrame(look);
        else (window as unknown as { __waited: number }).__waited = performance.now() - up;
      };
      look();
    }, { capture: true, once: true });
  });
  await select(page, ids[0]!);
  await expect(page.locator(".sticker-sheet")).toBeVisible();
  const waited = () => page.evaluate(() => (window as unknown as { __waited?: number }).__waited ?? 0);
  await expect.poll(waited).toBeGreaterThan(0);
  expect(await waited()).toBeGreaterThanOrEqual(95);
});

for (const screen of [PHONES[0]!, TABLETS[0]!, TABLETS[1]!]) {
  test(`a double tap opens a note where the zoom panel is about to stand at ${nameOf(screen)}`, async ({ page, browserName }) => {
    const { ids } = await room(page, screen);
    const hud = page.locator(".canvas-hud");
    const middle = await screenOf(page, ids[0]!);
    await page.touchscreen.tap(middle.x, middle.y);
    await expect(page.locator(".sticker-sheet")).toBeAttached();
    expect(await page.locator("[data-under-tap]").count(), "away from the finger it shows at once").toBe(0);
    await settled(page);
    const lifted = (await hud.boundingBox())!;
    const sheet = (await page.locator(".sticker-sheet").boundingBox())!;
    // Under the moved zoom panel, and under the sheet itself.
    for (const place of [{ x: lifted.x + lifted.width / 2, y: lifted.y + lifted.height / 2 }, { x: sheet.x + sheet.width / 2, y: sheet.y + 20 }]) {
      for (const gap of [80, 250]) {
        await page.touchscreen.tap(screen.width - 20, 90);
        await expect(page.locator(".sticker-sheet")).toHaveCount(0);
        await page.waitForTimeout(500);
        const at = await screenOf(page, ids[0]!);
        // A phone WebKit has no wheel of its own.
        await page.locator(".layer.overlay").evaluate((canvas, by) => canvas.dispatchEvent(new WheelEvent("wheel", {
          deltaX: by.x, deltaY: by.y, clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true,
        })), { x: at.x - place.x, y: at.y - place.y });
        await page.waitForTimeout(200);
        const zoom = (await board(page)).camera.zoom;
        await page.touchscreen.tap(place.x, place.y);
        await page.waitForTimeout(gap);
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, place), `${Math.round(place.y)} after ${gap} ms`).toContain("layer");
        await page.touchscreen.tap(place.x, place.y);
        // Two taps of a script are not a double tap for WebKit.
        if (browserName === "chromium") await expect(page.locator(".inline-editor")).toBeVisible();
        expect((await board(page)).camera.zoom).toBe(zoom);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
      }
    }
  });
}

/** Counters that leave their object or lie on a comment pin. */
const lostCounters = (page: Page, ids: string[]) =>
  page.evaluate((wanted) => {
    const { camera, widgets } = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number };
      widgets: { id: string; x: number; y: number; width: number; height: number }[] } }).__remo;
    const canvas = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    const objects = widgets.filter((widget) => wanted.includes(widget.id)).map((widget) => ({
      left: canvas.left + canvas.width / 2 + (widget.x - widget.width / 2 - camera.x) * camera.zoom,
      top: canvas.top + canvas.height / 2 + (widget.y - widget.height / 2 - camera.y) * camera.zoom,
      width: widget.width * camera.zoom, height: widget.height * camera.zoom,
    }));
    const pins = [...document.querySelectorAll(".comment-pin")].map((pin) => pin.getBoundingClientRect());
    const chips = [...document.querySelectorAll(".vote-chip")].map((chip) => chip.getBoundingClientRect());
    return {
      zoom: camera.zoom,
      count: chips.length,
      bad: chips.flatMap((chip) => {
        const own = objects.some((object) => chip.left >= object.left - 1 && chip.top >= object.top - 1 &&
          chip.right <= object.left + object.width + 1 && chip.bottom <= object.top + object.height + 1);
        const pinned = pins.some((pin) => chip.left < pin.right && chip.right > pin.left && chip.top < pin.bottom && chip.bottom > pin.top);
        return [...(own ? [] : [`outside at ${Math.round(chip.left)},${Math.round(chip.top)}`]), ...(pinned ? ["on a pin"] : [])];
      }),
    };
  }, ids);

for (const screen of [PHONES[1]!, TABLETS[0]!, { width: 1440, height: 900 }]) {
  test(`vote counters stay on their objects and off the pins from 10 to 400 % at ${nameOf(screen)} (UX-129, UX-113)`, async ({ page }) => {
    test.setTimeout(120_000);
    const { boardId, ids } = await room(page, screen, 6);
    ids.push(await seedObject(page, boardId, { type: "shape", x: 380, y: 240, width: 60, height: 60 }));
    for (const [at, id] of ids.entries()) {
      const made = await page.request.post(`/api/boards/${boardId}/comments`, {
        data: { anchor: { kind: "widget", widgetId: id, fx: 0.55 + (at % 4) * 0.13, fy: 0.95 }, body: "Почему так?" },
      });
      expect(made.ok(), await made.text()).toBeTruthy();
    }
    await vote(page, boardId, ids);
    await expect(page.locator(".comment-pin").first()).toBeAttached({ timeout: 15_000 });
    await settled(page);
    const out = page.locator(".canvas-hud").getByRole("button", { name: "Отдалить" });
    const into = page.locator(".canvas-hud").getByRole("button", { name: "Приблизить" });
    const problems: string[] = [];
    let seen = 0;
    const check = async () => {
      await page.waitForTimeout(60);
      const state = await lostCounters(page, ids);
      seen = Math.max(seen, state.count);
      problems.push(...state.bad.map((detail) => `${Math.round(state.zoom * 100)} %: ${detail}`));
      return state.zoom;
    };
    let zoom = await check();
    for (let step = 0; step < 16 && zoom > 0.11 && (await out.isEnabled()); step += 1) {
      await out.click();
      zoom = await check();
    }
    for (let step = 0; step < 26 && zoom < 3.9 && (await into.isEnabled()); step += 1) {
      await into.click();
      zoom = await check();
    }
    expect(problems).toEqual([]);
    expect(seen, "the counters were there").toBeGreaterThan(3);
  });
}

test("a finger votes on a small object through the whole counter (UX-129)", async ({ page }) => {
  const { boardId, ids } = await room(page, PHONES[1]!, 2);
  await vote(page, boardId, ids);
  const chip = page.locator(".vote-chip").first();
  const out = page.locator(".canvas-hud").getByRole("button", { name: "Отдалить" });
  for (let step = 0; step < 12 && !(await chip.evaluate((element) => element.classList.contains("mini"))); step += 1) {
    await out.tap();
    await page.waitForTimeout(80);
  }
  await expect(chip).toHaveClass(/mini/);
  await settled(page);
  // The number is a part of the target too, and so is the free part of the object above it.
  const box = (await chip.boundingBox())!;
  await page.touchscreen.tap(box.x + 6, box.y - 6);
  await expect(chip).toHaveClass(/mine/);
});

/** A room of `columns`×`rows` notes under a vote, seen whole: the button «Fit» was pressed. */
async function overview(page: Page, columns: number, rows: number) {
  await page.setViewportSize(PHONES[1]!);
  const account = await register(page, "overview", { title: TITLE });
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  const ids = await page.evaluate(([columns, rows]) => {
    const { seedNote } = (window as unknown as { __remo: { seedNote: (input: object) => void } }).__remo;
    return Array.from({ length: columns! * rows! }, (_, at) => {
      const id = `note-${at + 1}`;
      seedNote({ id, x: (at % columns!) * 200, y: Math.floor(at / columns!) * 200, width: 160, height: 160, text: `Идея ${at + 1}.` });
      return id;
    });
  }, [columns, rows]);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  await expect.poll(async () => (await board(page)).widgets.length).toBe(ids.length);
  await vote(page, account.boardId, ids);
  await page.locator(".canvas-hud").getByRole("button", { name: "Вписать", exact: true }).tap();
  await settled(page);
  return ids;
}

const numberOf = (page: Page, note: number) =>
  page.locator(".vote-chip").filter({ has: page.locator(`.vote-chip-button[aria-label*="Идея ${note}."]`) });

for (const [columns, rows] of [[5, 6], [8, 6]] as const) {
  test(`a room of ${columns}×${rows} notes seen whole on a phone takes votes (ADR-366 §5)`, async ({ page }) => {
    const ids = await overview(page, columns, rows);
    const targets = await page.locator(".vote-chip-button").evaluateAll((buttons) => buttons.map((button) => {
      const box = button.getBoundingClientRect();
      const drawn = button.parentElement!.querySelector(".vote-chip-count")!.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { small: Math.min(box.width, box.height) < 23.99, covered: !button.contains(hit), drawn: Math.max(drawn.width, drawn.height) };
    }));
    // The number under the zoom panel or the rail has no place to go.
    expect(targets.length).toBeGreaterThanOrEqual(ids.length - 2);
    expect(targets.filter((target) => target.small || target.covered || target.drawn > 20.5)).toEqual([]);
    expect((await lostCounters(page, ids)).bad).toEqual([]);

    const middle = async (note: number) => {
      const box = (await numberOf(page, note).getByRole("button").boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const chip = numberOf(page, columns + 2);
    const button = chip.getByRole("button");
    const at = await middle(columns + 2);
    await page.touchscreen.tap(at.x, at.y);
    await expect(chip).toHaveClass(/mine/);
    await expect(chip.locator(".vote-chip-count")).toHaveText("1");
    await expect(button).toHaveAccessibleName(/^Вернуть голос/);
    await page.touchscreen.tap(at.x, at.y);
    await expect(chip).not.toHaveClass(/mine/);
    await expect(chip.locator(".vote-chip-count")).toHaveText("0");
    await expect(button).toHaveAccessibleName(/^Отдать голос/);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(chip).toHaveClass(/mine/);
    await page.keyboard.press("Space");
    await expect(chip).not.toHaveClass(/mine/);

    // A drag and a pinch that start on a number belong to the canvas.
    const votes: string[] = [];
    page.on("request", (request) => { if (/\/votes/.test(request.url())) votes.push(request.method()); });
    const before = await board(page);
    const dragged = (state: typeof before) => state.widgets.find((note) => note.id === ids[columns + 1])!.y;
    await touch(page, [{ from: at, to: { x: at.x + 7, y: at.y + 80 } }]);
    await expect.poll(async () => dragged(await board(page)), "the note under the number is carried").toBeGreaterThan(dragged(before) + 100);
    const next = await middle(1);
    await touch(page, [{ from: next, to: { x: next.x + 7, y: next.y } }, { from: { x: next.x + 60, y: next.y }, to: { x: next.x + 120, y: next.y } }]);
    await expect.poll(async () => (await board(page)).camera.zoom).toBeGreaterThan(before.camera.zoom * 1.2);
    await settled(page);
    await expect(page.locator(".vote-chip.mine")).toHaveCount(0);
    expect(votes).toEqual([]);
  });
}

test("a room too large to vote for from afar says to come closer (ADR-366 §5)", async ({ page }) => {
  const ids = await overview(page, 12, 8);
  const line = page.locator(".vote-board-bar");
  await expect(page.locator(".vote-chip-button")).toHaveCount(0);
  await expect(line).toContainText("Приблизьте, чтобы голосовать");
  await expect(line).toBeInViewport({ ratio: 1 });
  expect(await collisions(page)).toEqual([]);
  await line.tap();
  const budget = page.locator(".facilitation-panel .rm-banner").first();
  await expect(budget).toContainText("Приблизьте, чтобы голосовать");
  await page.locator(".facilitation-panel").getByRole("button", { name: "Закрыть" }).tap();
  await zoomTo(page, ids[40]!, 0.2);
  await expect(line).toContainText("Голосование идёт");
  await line.tap();
  await expect(budget).toContainText("Нажмите на число на объекте");
  await page.locator(".facilitation-panel").getByRole("button", { name: "Закрыть" }).tap();
  await zoomTo(page, ids[40]!, 0.6);
  await line.tap();
  await expect(budget).toContainText("Нажмите «+» на объекте");
});

for (const screen of [PHONES[0]!, PHONES[2]!]) {
  for (const lang of ["ru", "en"] as const) {
    test(`the action of a dialog is on the screen at once at ${nameOf(screen)} in ${lang} (UX-136)`, async ({ page }) => {
      await page.setViewportSize(screen);
      const account = await register(page, "narrow-dialog", { title: TITLE });
      await page.goto(`/?lang=${lang}`);
      await page.getByRole("button", { name: lang === "ru" ? "Новая комната" : "New room", exact: true }).first().tap();
      const create = page.getByRole("button", { name: lang === "ru" ? "Создать комнату" : "Create room", exact: true });
      await expect(create).toBeInViewport({ ratio: 1 });
      await page.locator(".new-room-sheet input").first().fill("План");
      await expect(create).toBeInViewport({ ratio: 1 });
      await create.tap({ trial: true });
      await page.keyboard.press("Escape");

      await openBoard(page, account.slug, { lang, template: "empty" });
      await page.locator(".board-title-button").tap();
      await page.getByRole("menuitem", { name: lang === "ru" ? /^Экспорт/ : /^Export/ }).tap();
      const download = page.getByRole("button", { name: lang === "ru" ? "Скачать PNG" : "Download PNG", exact: true });
      await expect(download).toBeInViewport({ ratio: 1 });
      expect(await surfaceViolations(page, "export", ".export-sheet")).toEqual([]);
      // The form still scrolls to its end above the buttons.
      const last = page.locator(".export-import summary");
      await last.scrollIntoViewIfNeeded();
      await last.tap({ trial: true });
      await expect(download).toBeInViewport({ ratio: 1 });
    });
  }
}

for (const screen of [PHONES[0]!, PHONES[2]!, TABLETS[1]!]) {
  test(`everyone reads the time of the shared timer in the header at ${nameOf(screen)} (UX-155)`, async ({ page, browser, baseURL }) => {
    const { boardId, slug } = await room(page, screen, 1);
    await page.locator(".run-trigger").tap();
    await page.getByRole("menuitem", { name: /^Таймер/ }).tap();
    await page.getByRole("button", { name: "15 мин", exact: true }).tap();
    await enableLink(page, boardId);
    const context = await browser.newContext({ baseURL, viewport: screen, hasTouch: true, isMobile: browser.browserType().name() !== "firefox", locale: "ru-RU" });
    const guest = await context.newPage();
    await guest.goto(`/r/${slug}?lang=ru`);
    await guest.getByLabel("Имя").fill("Анастасия");
    await guest.getByRole("button", { name: "Войти в комнату" }).tap();
    for (const [who, view, lang] of [["leader", page, "ru"], ["leader", page, "en"], ["guest", guest, "ru"], ["guest", guest, "en"]] as const) {
      // The account keeps the language of its first page, whatever the address says.
      if (who === "leader") expect((await view.request.patch("/api/auth/preferences", { data: { lang } })).ok()).toBe(true);
      await view.goto(`/r/${slug}?lang=${lang}`);
      await expect(view.locator("html")).toHaveAttribute("lang", lang);
      const chip = view.locator(".topbar .session-chip").first();
      await expect(chip, `${who} ${lang}`).toHaveText(/^1[45]:\d\d$/, { timeout: 20_000 });
      await expect(chip).toBeInViewport({ ratio: 1 });
      expect(await surfaceViolations(view, `${who} ${lang}`, ".topbar"), `${who} ${lang}`).toEqual([]);
      const row = await view.evaluate(() => ({ page: document.documentElement.scrollWidth, screen: innerWidth }));
      expect(row.page, `${who} ${lang}`).toBeLessThanOrEqual(row.screen);
      await chip.tap();
      await expect(view.locator(".facilitation-panel")).toBeVisible();
    }
    await context.close();
  });
}

test("the text controls leave the note in sight while properties are open (ADR-366 §3)", async ({ page }) => {
  const { ids } = await room(page, PHONES[0]!, 2);
  await select(page, ids[0]!);
  await page.keyboard.press("Alt+Enter");
  await expect(page.locator("aside.inspector")).toBeVisible();
  await settled(page);
  await page.keyboard.press("Enter");
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await settled(page);
  const [note, bar] = [(await editor.boundingBox())!, (await page.locator(".sticky-bar").first().boundingBox())!];
  expect(note.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(await editor.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && (element.contains(hit) || hit.contains(element)));
  })).toBe(true);
  await page.keyboard.type("Новый текст");
  await expect(editor).toContainText("Новый текст");
});

/** Texts of an element over time, with a mark when the element cannot be seen. */
const watchSeen = (page: Page, selector: string) =>
  page.evaluate((wanted) => {
    const log: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = log;
    const look = () => {
      const element = document.querySelector(wanted);
      if (element) {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const entry = `${hit && element.contains(hit) ? "" : "hidden: "}${element.className}`;
        if (log.at(-1) !== entry) log.push(entry);
      }
      requestAnimationFrame(look);
    };
    look();
  }, selector);

for (const screen of [PHONES[0]!, PHONES[2]!]) {
  test(`a dialog answers beside its button at ${nameOf(screen)} (UX-136)`, async ({ page }) => {
    await page.setViewportSize(screen);
    const account = await register(page, "narrow-answer", { title: TITLE });
    await page.goto("/?lang=ru");
    await page.route("**/api/orgs/*/boards", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback());
    await page.getByRole("button", { name: "Новая комната", exact: true }).first().tap();
    await page.locator(".new-room-sheet input").first().fill("План");
    const create = page.getByRole("button", { name: "Создать комнату", exact: true });
    await create.tap();
    const failure = page.locator(".new-room-sheet").getByRole("alert");
    await expect(failure).toBeInViewport({ ratio: 1 });
    await expect(create).toBeInViewport({ ratio: 1 });

    await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Идея");
    await openBoard(page, account.slug, { lang: "ru", template: "empty" });
    await page.locator(".board-title-button").tap();
    await page.getByRole("menuitem", { name: /^Экспорт/ }).tap();
    await page.locator(".export-sheet .export-choice").filter({ hasText: "PDF" }).first().tap();
    await watchSeen(page, ".export-status");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).tap();
    await expect(page.locator(".export-status.done")).toBeInViewport({ ratio: 1, timeout: 20_000 });
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen))
      .toEqual(["export-status running", "export-status done"]);
    await expect(page.locator(".rm-dialog-notice[aria-live=polite] .export-status")).toBeVisible();
  });
}
