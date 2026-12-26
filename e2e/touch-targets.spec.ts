import { expect, type Page } from "@playwright/test";
import { openBoard, register, seedConnector, seedObject } from "./helpers";
import { board, screenOf, test, touch, zoomTo, type Point } from "./touch-helpers";

/** What a finger can take around an object (ADR-365, audit package PKG-04). */
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const SCREENS = [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 712, height: 1138 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 360, height: 640 },
];
const TABLET = SCREENS[0]!;

interface Line { id: string; type: string; start: string | null; end: string | null }
const lines = (page: Page): Promise<Line[]> => page.evaluate(() =>
  (window as unknown as { __remo: { widgets: Line[] } }).__remo.widgets.filter((entry) => entry.type === "connector")
    .map(({ id, type, start, end }) => ({ id, type, start, end })));

type Seed = { x: number; y: number; width?: number; height?: number; type?: string; content?: string };

/** A fitted room with these objects, with a line from the first to the second if asked, and an empty local history. */
async function room(page: Page, screen: { width: number; height: number }, seeds: Seed[], line?: { routing?: string; content?: string }) {
  await page.setViewportSize(screen);
  const account = await register(page, "touch-targets");
  const ids: string[] = [];
  for (const seed of seeds) {
    ids.push(await seedObject(page, account.boardId, { type: "shape", width: 200, height: 200, content: "", ...seed }));
  }
  let lineId = "";
  if (line) {
    lineId = await seedConnector(page, account.boardId, ids[0]!, ids[1]!);
    for (const [command, input] of [
      ["board.connector.update", line.routing && { id: lineId, routing: line.routing }],
      ["board.item.update", line.content && { id: lineId, patch: { content: line.content } }],
    ] as const) {
      if (!input) continue;
      const response = await page.request.post(`/api/boards/${account.boardId}/commands`, {
        headers: { "Idempotency-Key": `${command}-${lineId}` }, data: { command, input },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
    }
  }
  await openBoard(page, account.slug, { lang: "ru" });
  await expect.poll(async () => (await board(page)).widgets.length).toBe(seeds.length + (line ? 1 : 0));
  await page.waitForTimeout(400);
  return { ids, line: lineId };
}

/** Out from under the tool rail, which takes a fifth of a phone's width, and from the bottom panel. */
async function clearOfRail(page: Page, id: string) {
  const { width, height } = page.viewportSize()!;
  if (Math.min(width, height) < 500) await zoomTo(page, id, (await board(page)).camera.zoom * 0.7);
}

const tap = async (page: Page, at: Point) => page.touchscreen.tap(at.x, at.y);
const selected = async (page: Page) => (await board(page)).selectedIds;
const size = async (page: Page, id: string) => {
  const { width, height } = (await board(page)).widgets.find((entry) => entry.id === id)!;
  return { width, height };
};
const plus = (page: Page, side: "справа" | "слева" | "снизу" | "сверху") =>
  page.locator(".edge-continue-layer").getByRole("button", { name: `Продолжить ${side}`, exact: true });
const centreOf = async (page: Page, target: ReturnType<typeof plus>): Promise<Point> => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const undo = (page: Page) => page.locator(".tool-rail").getByRole("button", { name: /^Отменить/ });
/**
 * Undo with a finger. After a fast drag Chromium takes the next tap as the end of a fling and
 * makes no click of it, on a blank page too; the edge of the header takes that tap here.
 */
async function takeBack(page: Page) {
  await page.waitForTimeout(400);
  await page.touchscreen.tap(page.viewportSize()!.width / 2, 3);
  await page.waitForTimeout(400);
  // On a phone lying on its side the button is below the fold, and reaching it moves the page.
  if (page.viewportSize()!.height < 500) await page.keyboard.press("ControlOrMeta+z");
  else await undo(page).tap();
}
const chosen = (page: Page, ids: string[]) => expect.poll(() => selected(page)).toEqual(ids);

for (const screen of SCREENS) {
  const name = `${screen.width}×${screen.height}`;

  test(`a line and its end are taken from beside them at ${name} (UX-133)`, async ({ page }) => {
    const { ids: [a, b, d], line } = await room(page, screen, [
      { x: -300, y: 0 }, { x: 300, y: 0 }, { x: 0, y: 420 },
    ], {});
    const from = await screenOf(page, a!);
    const to = await screenOf(page, b!);
    const { zoom } = (await board(page)).camera;
    const middle = { x: (from.x + to.x) / 2, y: from.y };
    for (const off of [0, 10, 20]) {
      await tap(page, { x: middle.x, y: middle.y + off });
      await expect.poll(() => selected(page), `${off} px off the line`).toEqual([line]);
      await tap(page, { x: middle.x, y: middle.y + 60 });
      await chosen(page, []);
      await page.waitForTimeout(320); // Not a double tap with the next one.
    }

    await tap(page, middle);
    await chosen(page, [line]);
    const end = { x: to.x - 100 * zoom, y: to.y };
    const before = await board(page);
    // 16 px under the end and a little inside the object it holds on to.
    await touch(page, [{ from: { x: end.x + 3, y: end.y + 16 }, to: await screenOf(page, d!) }]);
    await expect.poll(async () => (await lines(page))[0]).toMatchObject({ start: a, end: d });
    const boxes = (all: typeof before) => all.widgets.filter((entry) => entry.type !== "connector");
    expect(boxes(await board(page)), "the neighbour stays").toEqual(boxes(before));
    await takeBack(page);
    await expect.poll(async () => (await lines(page))[0]).toMatchObject({ start: a, end: b });
    await expect(undo(page), "one line, one step").toBeDisabled();
  });

  test(`the round + connects and continues with two taps at ${name} (UX-132, UX-134, UX-141)`, async ({ page }) => {
    const { ids: [a, b] } = await room(page, screen, [{ x: -220, y: 0 }, { x: 220, y: 0 }]);
    await clearOfRail(page, b!);
    const confirm = page.locator(".edge-continue-card").getByRole("button", { name: "Связать", exact: true });
    for (const way of ["card", "plus"] as const) {
      await tap(page, await screenOf(page, a!));
      await chosen(page, [a!]);
      await tap(page, await centreOf(page, plus(page, "справа")));
      await expect(confirm).toBeVisible();
      await page.waitForTimeout(300);
      expect(await lines(page), "the first tap only asks").toEqual([]);

      const card = (await page.locator(".edge-continue-card").boundingBox())!;
      const button = (await plus(page, "справа").boundingBox())!;
      const apart = card.x >= button.x + button.width || card.x + card.width <= button.x ||
        card.y >= button.y + button.height || card.y + card.height <= button.y;
      expect(apart, "the card leaves the + free").toBe(true);
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(screen.width);

      await tap(page, await centreOf(page, way === "card" ? confirm : plus(page, "справа")));
      await expect.poll(async () => (await lines(page)).map(({ start, end }) => ({ start, end })), way)
        .toEqual([{ start: a, end: b }]);
      await takeBack(page);
      await expect.poll(() => lines(page)).toEqual([]);
      await expect(undo(page)).toBeDisabled();
    }

    // A free side: the second tap makes the next shape and opens its text.
    await tap(page, await screenOf(page, a!));
    await chosen(page, [a!]);
    await tap(page, await centreOf(page, plus(page, "снизу")));
    await expect(page.locator(".edge-continue-tip")).toContainText("Ещё раз");
    await tap(page, await centreOf(page, plus(page, "снизу")));
    await expect.poll(async () => (await board(page)).widgets.length).toBe(4);
    await expect(page.locator(".inline-editor")).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator(".inline-editor"), "the click after the tap does not close it").toBeVisible();
  });

  test(`a line is drawn from the round + with a finger at ${name} (UX-141)`, async ({ page }) => {
    const { ids: [a, b] } = await room(page, screen, [{ x: 0, y: -200 }, { x: 260, y: 200 }]);
    await clearOfRail(page, b!);
    await tap(page, await screenOf(page, a!));
    await chosen(page, [a!]);
    const before = await board(page);
    await touch(page, [{ from: await centreOf(page, plus(page, "снизу")), to: await screenOf(page, b!) }]);
    await expect.poll(async () => (await lines(page)).map(({ start, end }) => ({ start, end })))
      .toEqual([{ start: a, end: b }]);
    expect((await board(page)).camera).toEqual(before.camera);
    await takeBack(page);
    await expect.poll(() => lines(page)).toEqual([]);
    await expect(undo(page)).toBeDisabled();
  });

  test(`a corner and the rotation handle are taken from beside them at ${name} (UX-142)`, async ({ page }) => {
    const { ids: [a] } = await room(page, screen, [{ x: 0, y: 0, width: 260, height: 160 }]);
    // Small on the screen, as a new shape is: 104 × 64 px at 40 %.
    await zoomTo(page, a!, 0.4);
    const centre = await screenOf(page, a!);
    await tap(page, centre);
    await chosen(page, [a!]);
    const corner = { x: centre.x - 52 - 7, y: centre.y - 32 - 7 };
    const from = { x: corner.x - 10, y: corner.y - 10 };
    await touch(page, [{ from, to: { x: from.x - 40, y: from.y - 30 } }]);
    await expect.poll(async () => (await size(page, a!)).width).toBeGreaterThan(300);
    await chosen(page, [a!]);
    await takeBack(page);
    await expect.poll(() => size(page, a!)).toEqual({ width: 260, height: 160 });

    const round = { x: centre.x + 52 + 26, y: centre.y + 32 + 26 };
    await touch(page, [{ from: { x: round.x + 14, y: round.y + 10 }, to: { x: round.x - 40, y: round.y + 60 } }]);
    await expect.poll(() => page.evaluate((id) => (window as unknown as {
      __remo: { widgets: { id: string; rotation?: number }[] };
    }).__remo.widgets.find((entry) => entry.id === id)!.rotation ?? 0, a!)).toBeGreaterThan(5);
  });
}

for (const zoom of [0.1, 0.4, 1, 4]) {
  test(`small objects are still moved and chosen beside the handles at ${zoom * 100} %`, async ({ page }) => {
    // 32 px objects 40 px apart, whatever the zoom: every finger zone overlaps the neighbour.
    const side = 32 / zoom;
    const { ids: [a, b] } = await room(page, TABLET, [
      { x: 0, y: 0, width: side, height: side }, { x: side + 6 / zoom, y: side + 6 / zoom, width: side, height: side },
    ]);
    await zoomTo(page, a!, zoom);
    const at = await screenOf(page, a!);
    await tap(page, at);
    await chosen(page, [a!]);
    await touch(page, [{ from: at, to: { x: at.x - 60, y: at.y - 40 } }]);
    await expect.poll(async () => (await board(page)).widgets.find((entry) => entry.id === a)!.x * zoom).toBeLessThan(-40);
    expect(await size(page, a!)).toEqual({ width: side, height: side });
    await takeBack(page);
    await expect.poll(async () => (await board(page)).widgets.find((entry) => entry.id === a)!.x).toBeCloseTo(0, 1);

    // The corner handle and the round one lie over the neighbour; a tap chooses it all the same.
    await chosen(page, [a!]);
    await tap(page, await screenOf(page, b!));
    await chosen(page, [b!]);
  });
}

for (const zoom of [0.4, 1]) {
  test(`a flat text is moved by its middle, and a line is drawn from beside it at ${zoom * 100} %`, async ({ page }) => {
    // A text has connector points instead of the "+": 9 px off each side of a 24 px high box.
    const { ids: [a, b] } = await room(page, TABLET, [
      { type: "text", x: 0, y: 0, width: 96 / zoom, height: 24 / zoom, content: "Да" },
      { x: 0, y: 200 / zoom, width: 100 / zoom, height: 100 / zoom },
    ]);
    await zoomTo(page, a!, zoom);
    const place = async () => (await board(page)).widgets.find((entry) => entry.id === a)!;
    for (const off of [0, 8]) {
      const at = await screenOf(page, a!);
      await tap(page, at);
      await chosen(page, [a!]);
      const from = { x: at.x, y: at.y + off };
      await touch(page, [{ from, to: { x: from.x - 70, y: from.y - 50 } }]);
      await expect.poll(async () => (await place()).x * zoom, `${off} px under the middle`).toBeLessThan(-40);
      expect(await lines(page)).toEqual([]);
      await takeBack(page);
      await expect.poll(async () => (await place()).x).toBeCloseTo(0, 1);
    }
    const at = await screenOf(page, a!);
    await touch(page, [{ from: { x: at.x, y: at.y + 12 + 9 + 16 }, to: await screenOf(page, b!) }]);
    await expect.poll(async () => (await lines(page)).map(({ start, end }) => ({ start, end })))
      .toEqual([{ start: a, end: b }]);
  });
}

for (const routing of ["elbow", "straight", "curved"]) {
  test(`the label of a line is taken 20 px from its edge on every side, not the bend: ${routing} (UX-133)`, async ({ page }) => {
    const { ids: [a, b], line } = await room(page, TABLET, [{ x: -300, y: 0 }, { x: 300, y: 60 }], { routing, content: "согласовать" });
    const shape = () => page.evaluate((id) => {
      const remo = (window as unknown as { __remo: {
        widgets: { id: string; labelAt: unknown }[]; connectorPath: (id: string) => unknown;
      } }).__remo;
      return { labelAt: remo.widgets.find((entry) => entry.id === id)!.labelAt, path: remo.connectorPath(id) };
    }, line);
    const from = await screenOf(page, a!);
    const to = await screenOf(page, b!);
    const label = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const half = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `500 13px ${getComputedStyle(document.body).fontFamily}`;
      return { width: ctx.measureText("согласовать").width / 2 + 6, height: 10.4 };
    });
    const { camera } = await board(page);
    const [x, y] = [half.width * camera.zoom + 20, half.height * camera.zoom + 20];
    await tap(page, label);
    await chosen(page, [line]);
    const before = await shape();
    expect(before.labelAt).toBeNull();
    for (const [dx, dy] of [[0, y], [0, -y], [x, 0], [-x, 0], [x, y], [-x, -y], [0, 13], [30, 13]] as const) {
      const start = { x: label.x + dx, y: label.y + dy };
      await touch(page, [{ from: start, to: { x: start.x + 60, y: start.y + 10 } }]);
      await expect.poll(async () => (await shape()).labelAt, `from ${Math.round(dx)}, ${Math.round(dy)}`).not.toBeNull();
      expect((await shape()).path, "the line keeps its form").toEqual(before.path);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await shape()).labelAt).toBeNull();
    }
  });
}
