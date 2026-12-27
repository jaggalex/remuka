import { expect, type Page } from "@playwright/test";
import { enableLink, ensureProperties, freshBoard, seedConnector, seedNote, seedObject, settleCamera } from "./helpers";
import { board, screenOf, test, type Point } from "./touch-helpers";

/** A line and a card are chosen like any other object, and a line knows its author (ADR-372). */

const selected = async (page: Page) => [...(await board(page)).selectedIds].sort();
const ids = async (page: Page, type: string) =>
  (await board(page)).widgets.filter((entry) => entry.type === type).map((entry) => entry.id);

/** The middle of the longest segment of a line, on the screen. */
const onLine = (page: Page, id: string): Promise<Point> => page.evaluate((wanted) => {
  const { camera, connectorPath } = (window as unknown as { __remo: {
    camera: Point & { zoom: number }; connectorPath: (id: string) => Point[];
  } }).__remo;
  const points = connectorPath(wanted);
  const pairs = points.slice(1).map((to, index) => ({ from: points[index]!, to }));
  const length = ({ from, to }: { from: Point; to: Point }) => Math.hypot(to.x - from.x, to.y - from.y);
  const { from, to } = pairs.sort((a, b) => length(b) - length(a))[0]!;
  const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2 + ((from.x + to.x) / 2 - camera.x) * camera.zoom,
    y: rect.top + rect.height / 2 + ((from.y + to.y) / 2 - camera.y) * camera.zoom,
  };
}, id);

async function click(page: Page, at: Point, key?: "Shift" | "Control" | "Meta") {
  if (key) await page.keyboard.down(key);
  await page.mouse.click(at.x, at.y);
  if (key) await page.keyboard.up(key);
}

/** a → b → c inside one section. */
async function diagram(page: Page, tag: string) {
  const account = await freshBoard(page, tag, { user: "Ada", template: "empty" });
  const frame = await seedObject(page, account.boardId, { type: "frame", title: "Flow", x: 0, y: 0, width: 1300, height: 600 });
  const notes: string[] = [];
  for (const x of [-440, 0, 440]) notes.push(await seedNote(page, account.boardId, { x, y: 0 }, undefined, "", frame));
  const [a, b, c] = notes as [string, string, string];
  const ab = await seedConnector(page, account.boardId, a, b);
  const bc = await seedConnector(page, account.boardId, b, c);
  await expect.poll(async () => (await board(page)).widgets.length).toBe(6);
  await page.locator(".rm-zoom").getByRole("button", { name: /Fit/ }).first().click();
  await settleCamera(page);
  return { account, frame, a, b, c, ab, bc };
}

test("Shift, Ctrl and ⌘ with a click add a line and take it out, for an editor and a reader (UX-090)", async ({ page, browser }) => {
  const { account, a, ab, bc } = await diagram(page, "line-add");
  const run = async (who: Page) => {
    for (const key of ["Shift", "Control", "Meta"] as const) {
      await click(who, await screenOf(who, a));
      await expect.poll(() => selected(who)).toEqual([a]);
      await click(who, await onLine(who, ab), key);
      await expect.poll(() => selected(who), key).toEqual([a, ab].sort());
      await click(who, await onLine(who, bc), key);
      await expect.poll(() => selected(who), key).toEqual([a, ab, bc].sort());
      await click(who, await onLine(who, ab), key);
      await expect.poll(() => selected(who), key).toEqual([a, bc].sort());
      await click(who, await screenOf(who, a), key);
      await expect.poll(() => selected(who), key).toEqual([bc]);
      await click(who, await onLine(who, bc), key);
      await expect.poll(() => selected(who), key).toEqual([]);
    }
  };
  await run(page);
  // A locked line is chosen like the others.
  await click(page, await onLine(page, ab));
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await run(page);
  expect((await board(page)).widgets).toHaveLength(6);

  await enableLink(page, account.boardId);
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 900 } });
  try {
    const reader = await context.newPage();
    await reader.goto(`/r/${account.slug}?lang=en`);
    await reader.getByRole("button", { name: "Enter room", exact: true }).click();
    await expect.poll(async () => (await board(reader)).widgets.length).toBe(6);
    await settleCamera(reader);
    await run(reader);
  } finally {
    await context.close();
  }
});

test("Shift and Ctrl with a click add a card of another column (UX-090)", async ({ page }) => {
  await freshBoard(page, "card-add");
  await settleCamera(page);
  const cards = await page.evaluate(() => {
    const { camera, layouts } = (window as unknown as { __remo: {
      camera: Point & { zoom: number }; layouts: { placements: ({ cardId: string } & Point)[] }[];
    } }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return layouts[0]!.placements.map((card) => ({
      id: card.cardId,
      x: rect.left + rect.width / 2 + (card.x - camera.x) * camera.zoom,
      y: rect.top + rect.height / 2 + (card.y - camera.y) * camera.zoom,
    }));
  });
  const first = cards[0]!;
  const other = cards.find((card) => card.x > first.x + 40)!;
  const before = (await board(page)).widgets.length;
  for (const key of ["Shift", "Control"] as const) {
    await click(page, first);
    await expect.poll(() => selected(page)).toEqual([first.id]);
    await click(page, other, key);
    await expect.poll(() => selected(page), key).toEqual([first.id, other.id].sort());
    await click(page, first, key);
    await expect.poll(() => selected(page), key).toEqual([other.id]);
  }
  expect((await board(page)).widgets).toHaveLength(before);
});

test("the right button takes the line that the left one takes, inside a section (UX-091)", async ({ page }) => {
  const { frame, a, ab, bc } = await diagram(page, "line-menu");
  const title = page.locator(".context-menu").first();
  const at = await onLine(page, ab);
  for (const chosen of [false, true]) {
    if (chosen) await click(page, at);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await expect(title).toContainText("Connector");
    await expect.poll(() => selected(page)).toEqual([ab]);
    await page.keyboard.press("Escape");
  }
  // Inside a selection of several the menu is about them all (ADR-058).
  await click(page, await screenOf(page, a));
  await click(page, at, "Shift");
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(title).toBeVisible();
  await expect.poll(() => selected(page)).toEqual([a, ab].sort());
  await page.keyboard.press("Escape");
  // Beside the line it is still the section.
  const beside = await onLine(page, bc);
  await page.mouse.click(beside.x, beside.y + 60, { button: "right" });
  await expect.poll(() => selected(page)).toEqual([frame]);
});

test("Info names who drew a line and when, however it was drawn (UX-094)", async ({ page }) => {
  const account = await freshBoard(page, "line-info", { user: "Ada", template: "empty" });
  await ensureProperties(page);
  const [a, b] = [
    await seedNote(page, account.boardId, { x: -300, y: 0 }), await seedNote(page, account.boardId, { x: 300, y: 0 }),
  ];
  await expect.poll(async () => (await board(page)).widgets.length).toBe(2);
  await page.locator(".rm-zoom").getByRole("button", { name: /Fit/ }).first().click();
  await settleCamera(page);
  const info = async (id: string, find: (page: Page, id: string) => Promise<Point>) => {
    await ensureProperties(page);
    await settleCamera(page);
    await click(page, await find(page, id));
    await expect.poll(() => selected(page)).toEqual([id]);
    const panel = page.locator("aside.inspector");
    const fold = panel.getByText("More settings", { exact: true });
    const more = panel.getByRole("button", { name: "More actions", exact: true });
    await expect(more.or(fold).first()).toBeVisible();
    if (!(await more.isVisible())) await fold.click();
    await more.click();
    await page.getByRole("menuitem", { name: /^Info/ }).click();
    const card = page.locator(".info-card");
    await expect(card.locator(".info-row").filter({ hasText: "Created by" })).toContainText("Ada");
    await expect(card.locator(".info-row").filter({ hasText: /\d{4}/ })).not.toHaveCount(0);
    await expect(card).not.toContainText("Unknown");
    await card.getByRole("button", { name: "Close" }).click();
  };
  const drawn = async () => {
    await expect.poll(async () => (await ids(page, "connector")).length).toBe(1);
    const line = (await ids(page, "connector"))[0]!;
    await info(line, onLine);
    return line;
  };
  // «Connect» for two chosen objects.
  await click(page, await screenOf(page, a));
  await click(page, await screenOf(page, b), "Shift");
  await page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Connector", exact: true }).click();
  await drawn();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await ids(page, "connector")).length).toBe(0);

  // A drag from the "+" to the other object.
  await click(page, await screenOf(page, a));
  const plus = (await page.getByRole("button", { name: "Continue to the right" }).boundingBox())!;
  const target = await screenOf(page, b);
  await page.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await page.mouse.up();
  await drawn();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await ids(page, "connector")).length).toBe(0);

  // A click on the "+": the copy and its line.
  await click(page, await screenOf(page, a));
  await page.getByRole("button", { name: "Continue below" }).click();
  await expect.poll(async () => (await ids(page, "sticky_note")).length).toBe(3);
  await page.keyboard.press("Escape");
  await drawn();
  const copy = (await ids(page, "sticky_note")).find((id) => id !== a && id !== b)!;
  await info(copy, screenOf);
});
