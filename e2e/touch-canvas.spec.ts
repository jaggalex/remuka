import { expect, test, type Page } from "@playwright/test";
import { openBoard, register, seedObject } from "./helpers";
import { bareCanvas, board, eachCase, pinch, rested, screenOf, touch, worldAt, type Point } from "./touch-helpers";

/** The board under one and two fingers (ADR-360, audit package PKG-01). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];
const TABLET = SCREENS[0]!;
const PHONE = SCREENS[2]!;

const seedSquare = (page: Page, boardId: string, side: number, x = 0) => seedObject(page, boardId, {
  type: "sticky_note", x, y: 0, width: side, height: side, content: "Повестка",
});

/** A room with this one note and nothing to undo: the note was there before the page opened. */
async function room(page: Page, screen: { width: number; height: number }, side = 200) {
  await page.setViewportSize(screen);
  const account = await register(page, "touch-canvas");
  const note = await seedSquare(page, account.boardId, side);
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await page.waitForTimeout(300);
  return { ...account, note };
}

const undo = (page: Page) => page.locator(".tool-rail").getByRole("button", { name: /^Отменить/ });
const tool = (page: Page, name: string) =>
  page.locator(".tool-rail").getByRole("button", { name, exact: true });

/** The document is what it was, and there is nothing to take back. */
async function expectUntouched(page: Page, before: Awaited<ReturnType<typeof board>>) {
  await page.waitForTimeout(300);
  const after = await board(page);
  expect(after.widgets).toEqual(before.widgets);
  await expect(undo(page)).toBeDisabled();
}

/** Both focal points name the same place of the board. */
function expectSame(actual: Point, expected: Point, zoom: number) {
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y) * zoom).toBeLessThan(2);
}

for (const screen of SCREENS) {
  const size = `${screen.width}×${screen.height}`;

  test(`one finger on bare canvas moves the board at ${size} (UX-064)`, async ({ page }) => {
    const { note } = await room(page, screen);
    const at = await screenOf(page, note);
    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([note]);
    // The zoom panel steps up over the sheet (ADR-366): look for bare canvas once it has.
    await page.waitForTimeout(350);

    const from = await bareCanvas(page);
    const to = { x: from.x - 60, y: from.y - 24 };
    const held = await worldAt(page, from);
    const before = await board(page);
    await touch(page, [{ from, to }]);
    await expect.poll(async () => (await board(page)).camera.x).not.toBe(before.camera.x);
    const after = await board(page);
    expect(after.camera.zoom).toBe(before.camera.zoom);
    expectSame(await worldAt(page, to), held, after.camera.zoom);
    expect(after.selectedIds, "looking around keeps the selection").toEqual([note]);
    await expectUntouched(page, before);

    // A tap still clears it.
    const bare = await bareCanvas(page);
    await page.touchscreen.tap(bare.x, bare.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([]);
  });

  test(`two fingers on bare canvas zoom the board around them at ${size} (UX-063)`, async ({ page }) => {
    // A larger note is fitted at a smaller zoom, which leaves room to grow three times.
    await room(page, screen, 600);
    const centre = await bareCanvas(page);
    const held = await worldAt(page, centre);
    const before = await board(page);
    await touch(page, pinch(centre, 50, 150));
    await expect.poll(async () => (await board(page)).camera.zoom / before.camera.zoom).toBeCloseTo(3, 1);
    const wide = await board(page);
    expectSame(await worldAt(page, centre), held, wide.camera.zoom);
    expect(wide.pageScale).toBe(1);

    await touch(page, pinch(centre, 150, 50));
    await expect.poll(async () => (await board(page)).camera.zoom / before.camera.zoom).toBeCloseTo(1, 1);
    await expectUntouched(page, before);
  });

  test(`two fingers on a note, selected or not, zoom and leave it in place at ${size} (UX-065, UX-066)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await eachCase(page, { tag: "touch-canvas" }, [false, true], (selected) => `two fingers on ${selected ? "a selected" : "a"} note at ${size}`, async (selected, boardId) => {
      // The note takes most of the screen, so fingers also meet the handles and "+" on it.
      const note = await seedSquare(page, boardId, 1200);
      await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
      await page.locator(".canvas-hud").getByRole("button", { name: "Вписать", exact: true }).tap();
      await rested(page);
      const centre = await screenOf(page, note);
      if (selected) {
        await page.touchscreen.tap(centre.x, centre.y);
        await expect.poll(async () => (await board(page)).selectedIds).toEqual([note]);
      }
      const before = await board(page);
      await touch(page, pinch(centre, 60, 150));
      await expect.poll(async () => (await board(page)).camera.zoom / before.camera.zoom).toBeCloseTo(2.5, 1);
      const after = await board(page);
      expect(after.pageScale).toBe(1);
      expect(after.selectedIds).toEqual(before.selectedIds);
      await expectUntouched(page, before);
    });
  });

  test(`two fingers on the panels never enlarge the page at ${size} (UX-156)`, async ({ page }) => {
    await room(page, screen);
    const centreOf = async (selector: string) => {
      const box = (await page.locator(selector).first().boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const inside = (centre: Point) => pinch(centre, 24, 24 + 2 * Math.min(80, centre.x - 14));

    const hud = await centreOf(".canvas-hud");
    const zoom = (await board(page)).camera.zoom;
    await touch(page, inside(hud));
    expect((await board(page)).pageScale, "zoom panel").toBe(1);
    // As with a trackpad pinch over a panel that lies on the board (useCanvasWheel).
    expect((await board(page)).camera.zoom).toBeGreaterThan(zoom);

    const still = (await board(page)).camera;
    for (const selector of [".topbar", ".tool-rail-panel"]) {
      const centre = await centreOf(selector);
      await touch(page, selector === ".topbar" ? inside({ ...centre, x: Math.max(centre.x, 120) }) : [
        { from: { x: centre.x, y: centre.y - 12 }, to: { x: centre.x, y: centre.y - 90 } },
        { from: { x: centre.x, y: centre.y + 12 }, to: { x: centre.x, y: centre.y + 90 } },
      ]);
      expect((await board(page)).pageScale, selector).toBe(1);
    }
    await page.getByRole("button", { name: /^Меню комнаты:/ }).tap();
    const menu = page.getByRole("menu").first();
    await expect(menu).toBeVisible();
    await page.waitForTimeout(300);
    await touch(page, inside(await centreOf('[role="menu"]')));
    expect((await board(page)).pageScale, "room menu").toBe(1);
    expect((await board(page)).camera).toEqual(still);
  });

  test(`turning the device keeps the view at ${size} (UX-157)`, async ({ page }) => {
    await room(page, screen, 900);
    const more = page.locator(".canvas-hud").getByRole("button", { name: "Приблизить" });
    await more.tap();
    await more.tap();
    const from = await bareCanvas(page, 120, 50).catch(() => null);
    if (from) await touch(page, [{ from, to: { x: from.x - 40, y: from.y - 20 } }]);
    const chosen = (await board(page)).camera;
    const turned = { width: screen.height, height: screen.width };
    for (const next of [turned, screen, turned, screen]) {
      await page.setViewportSize(next);
      await page.waitForTimeout(300);
      expect((await board(page)).camera).toEqual(chosen);
    }
  });
}

for (const screen of [TABLET, PHONE]) {
  const size = `${screen.width}×${screen.height}`;

  test(`one finger still moves an object, and the second one takes the move back at ${size}`, async ({ page }) => {
    const { note } = await room(page, screen);
    const before = await board(page);
    const from = await screenOf(page, note);
    const lead = { x: from.x + 50, y: from.y + 50 };
    const second = { x: from.x + 100, y: from.y - 60 };
    await touch(page, [
      { from, to: { x: lead.x - 30, y: lead.y + 40 } },
      { from: second, to: { x: second.x + 30, y: second.y - 40 } },
    ], lead);
    const pinched = await board(page);
    expect(pinched.camera.zoom).toBeGreaterThan(before.camera.zoom);
    expect(pinched.selectedIds).toEqual([]);
    await expectUntouched(page, before);

    const at = await screenOf(page, note);
    const held = await board(page);
    await touch(page, [{ from: at, to: { x: at.x + 40, y: at.y + 40 } }]);
    await expect(undo(page)).toBeEnabled();
    const moved = await board(page);
    expect(moved.camera).toEqual(held.camera);
    expect(moved.widgets[0]!.x).toBeGreaterThan(before.widgets[0]!.x);
    expect(moved.selectedIds).toEqual([note]);
  });

  test(`a second finger cancels a shape being drawn and a note being placed at ${size}`, async ({ page }) => {
    await room(page, screen);
    const from = await bareCanvas(page, 170, 60);
    const fingers = pinch(from, 60, 160);
    for (const name of ["Фигура", "Стикер"]) {
      // A sticker is placed by a series tool: two presses within 400 ms arm it, one adds a note.
      if (name === "Стикер") await tool(page, name).dblclick();
      else await tool(page, name).tap();
      await page.waitForTimeout(600);
      const before = await board(page);
      expect(before.widgets, name).toHaveLength(1);
      await touch(page, fingers, { x: from.x - 60, y: from.y + 20 });
      expect((await board(page)).camera.zoom, name).toBeGreaterThan(before.camera.zoom);
      await touch(page, pinch(from, 160, 60));
      await expectUntouched(page, before);
      await page.keyboard.press("Escape");
    }
  });

  test(`a tool draws with one finger and a double tap adds a note at ${size}`, async ({ page }) => {
    await room(page, screen);
    const { camera } = await board(page);
    await tool(page, "Фигура").tap();
    await page.waitForTimeout(600);
    const from = await bareCanvas(page, 170, 60);
    await touch(page, [{ from: { x: from.x - 60, y: from.y - 25 }, to: { x: from.x + 20, y: from.y + 25 } }]);
    await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
    const shape = (await board(page)).widgets.find((widget) => widget.type === "shape")!;
    expect(shape.width * camera.zoom).toBeCloseTo(80, 0);
    expect((await board(page)).camera).toEqual(camera);

    // On a phone the zoom bar comes back when the selection is gone, so clear it first:
    // otherwise the second tap may land on a button that was not there for the first.
    const clear = await bareCanvas(page, 40, 40);
    await page.touchscreen.tap(clear.x, clear.y);
    await expect.poll(async () => (await board(page)).selectedIds).toEqual([]);
    await page.waitForTimeout(600);
    const bare = await bareCanvas(page, 40, 40);
    await page.touchscreen.tap(bare.x, bare.y);
    await page.touchscreen.tap(bare.x, bare.y);
    if (page.context().browser()!.browserType().name() === "chromium") {
      await expect(page.locator(".inline-editor")).toBeVisible();
    }
  });
}

test("a pen draws its marquee with a palm resting on the board", async ({ page }) => {
  const { note } = await room(page, TABLET);
  for (let step = 0; step < 4; step += 1) await page.getByRole("button", { name: "Отдалить" }).tap();
  await page.waitForTimeout(300);
  const start = await bareCanvas(page, 300, 300);
  const before = await board(page);
  await page.evaluate(({ x, y }) => {
    const canvas = document.querySelector(".layer.overlay")!;
    const send = (type: string, pointerId: number, pointerType: string, dx: number, dy: number) =>
      canvas.dispatchEvent(new PointerEvent(type, {
        pointerId, pointerType, isPrimary: true, bubbles: true, cancelable: true,
        clientX: x + dx, clientY: y + dy, button: type === "pointermove" ? -1 : 0, buttons: 1,
      }));
    send("pointerdown", 7, "touch", 100, 100);
    send("pointermove", 7, "touch", 102, 101);
    send("pointerdown", 9, "pen", 0, 0);
    send("pointermove", 7, "touch", 130, 130);
    send("pointerdown", 8, "touch", 120, 40);
    send("pointermove", 8, "touch", 60, 40);
    send("pointermove", 9, "pen", -2000, -2000);
    send("pointerup", 8, "touch", 60, 40);
    send("pointerup", 7, "touch", 130, 130);
    send("pointerup", 9, "pen", -2000, -2000);
  }, start);
  await expect.poll(async () => (await board(page)).selectedIds).toEqual([note]);
  expect((await board(page)).camera).toEqual(before.camera);
});

test("a panel over the board and a header menu keep scrolling under one finger", async ({ page }) => {
  test.skip(page.context().browser()!.browserType().name() !== "chromium", "needs the browser's own scrolling");
  await room(page, { width: 844, height: 390 });
  // Any scrolling box inside the canvas area: its panels are many and all are built this way.
  await page.evaluate(() => {
    const panel = document.createElement("div");
    panel.id = "scroller";
    panel.style.cssText = "position:absolute;z-index:99;left:200px;top:60px;width:200px;height:200px;overflow:auto";
    panel.innerHTML = "<div style='height:900px'>panel</div>";
    document.querySelector(".canvas-wrap")!.append(panel);
  });
  const swipe = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    const x = box.x + box.width / 2;
    await touch(page, [{ from: { x, y: box.y + box.height - 20 }, to: { x, y: box.y + 20 } }]);
    await expect.poll(() => page.locator(selector).evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  };
  const { camera } = await board(page);
  await swipe("#scroller");
  await page.evaluate(() => document.querySelector("#scroller")!.remove());

  await page.locator(".account-button").tap();
  await page.waitForTimeout(300);
  await page.locator(".topbar-account .rm-popover").evaluate((menu) => {
    [menu, ...menu.querySelectorAll("*")].find((node) => node.scrollHeight > node.clientHeight + 1 &&
      /auto|scroll/.test(getComputedStyle(node).overflowY))!.id = "scroller";
  });
  await swipe("#scroller");
  expect((await board(page)).camera).toEqual(camera);
});

test("a pinch that starts on the armed round + creates nothing", async ({ page }) => {
  const { boardId, note } = await room(page, TABLET);
  // A neighbour in the right slot: the first tap offers a choice, the next one acts.
  await seedSquare(page, boardId, 200, 440);
  await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
  await page.locator(".canvas-hud").getByRole("button", { name: "Вписать", exact: true }).tap();
  await rested(page);
  const at = await screenOf(page, note);
  await page.touchscreen.tap(at.x, at.y);
  const plus = page.getByRole("button", { name: /справа/ }).first();
  await plus.tap();
  await expect(page.locator(".edge-continue-card")).toBeVisible();
  const box = (await page.locator(".edge-continue.is-selected").boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const before = await board(page);
  await touch(page, [
    { from, to: { x: from.x - 60, y: from.y } },
    { from: { x: from.x + 20, y: from.y + 120 }, to: { x: from.x + 60, y: from.y + 200 } },
  ]);
  await expect.poll(async () => (await board(page)).camera.zoom).toBeGreaterThan(before.camera.zoom * 1.2);
  await expectUntouched(page, before);
  await expect(page.locator(".edge-continue.is-selected")).toHaveCount(0);
});

test("a column width taken away from the pointer is not stored", async ({ page }) => {
  await page.setViewportSize(TABLET);
  const account = await register(page, "touch-column");
  await openBoard(page, account.slug, { lang: "ru", template: "empty" });
  await tool(page, "Ещё").tap();
  await page.getByRole("menuitem", { name: "Таблица", exact: true }).tap();
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  // The reload empties the local history; the whole table on the screen uncovers its handles.
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(1);
  await page.waitForTimeout(300);
  const id = (await board(page)).widgets[0]!.id;
  const layout = () => page.evaluate((wanted) => {
    const { widgets } = (window as unknown as { __remo: { widgets: { id: string; layout?: unknown }[] } }).__remo;
    return JSON.stringify(widgets.find((entry) => entry.id === wanted)!.layout);
  }, id);
  const at = await screenOf(page, id);
  await page.touchscreen.tap(at.x, at.y + 60);
  const handle = page.locator(".table-resize.is-column").first();
  await expect(handle).toBeVisible();
  const before = await layout();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + box.height / 2, { steps: 4 });
  await expect(page.locator(".table-resize-value")).toBeVisible();
  // The event a second finger or the system sends to whoever holds the pointer.
  await handle.dispatchEvent("pointercancel", { bubbles: true });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await layout()).toBe(before);
  await expect(undo(page)).toBeDisabled();
});

test("a page enlarged before the room was opened can be returned with two fingers", async ({ page }) => {
  test.skip(page.context().browser()!.browserType().name() !== "chromium", "needs the browser's own page zoom");
  await room(page, PHONE);
  const { camera } = await board(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await expect.poll(async () => (await board(page)).pageScale).toBeGreaterThan(1.5);
  await page.waitForTimeout(200);
  await touch(page, pinch({ x: 195, y: 400 }, 300, 60));
  await expect.poll(async () => (await board(page)).pageScale).toBe(1);
  expect((await board(page)).camera).toEqual(camera);
});
