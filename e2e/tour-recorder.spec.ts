import { expect, test, type Page } from "@playwright/test";
import {
  openBoard,
  openDeckPanel,
  register,
  seedObject,
  seedConnector,
  settleCamera,
  waitForBoardEditor,
} from "./helpers";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function prepare(page: Page, ru = false) {
  const { boardId, slug } = await register(page, "recorder", ru ? { title: "Путь платежа" } : {});
  const frame = await seedObject(page, boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 1100,
    height: 480,
    title: ru ? "Оплата заказа" : "Checkout",
  });
  const shape = (x: number, content: string) =>
    seedObject(page, boardId, { type: "shape", x, y: 0, width: 210, height: 140, content, parentId: frame });
  const shop = await shape(-360, ru ? "Магазин" : "Store");
  const gateway = await shape(0, ru ? "Платёжный шлюз" : "Gateway");
  const bank = await shape(360, ru ? "Банк" : "Bank");
  const arrow = await seedConnector(page, boardId, shop, gateway);
  await seedConnector(page, boardId, gateway, bank);
  await openBoard(page, slug, { template: "empty", lang: ru ? "ru" : "en" });
  if (!ru) await waitForBoardEditor(page);
  await openDeckPanel(page);
  for (const label of ru ? ["Экскурсии", "Новая экскурсия"] : ["Tours", "New tour"])
    await button(page, label).click();
  await page
    .getByLabel(ru ? "Название экскурсии" : "Tour title", { exact: true })
    .fill(ru ? "Оплата" : "Payments");
  await button(page, ru ? "Добавить обзор" : "Add overview").click();
  await button(page, ru ? "Записать показ" : "Record walkthrough").click();
  await settleCamera(page);
  return { boardId, shop, gateway, bank, arrow, slug };
}
async function point(page: Page, x: number, y = 0) {
  return page.evaluate(
    ({ x, y }) => {
      const c = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number } } }).__remo
        .camera;
      const r = document.querySelector(".layer.board")!.getBoundingClientRect();
      return { x: r.left + r.width / 2 + (x - c.x) * c.zoom, y: r.top + r.height / 2 + (y - c.y) * c.zoom };
    },
    { x, y },
  );
}
async function click(page: Page, x: number, y = 0) {
  const p = await point(page, x, y);
  await page.mouse.click(p.x, p.y);
}
async function routes(page: Page, boardId: string) {
  const response = await page.request.get("/api/boards/" + boardId + "/tours", {
    headers: { "X-Remo-Tour-Schema": "2" },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).tours;
}
test("record, pause, preview, undo and save a local step", async ({ page }) => {
  const { boardId, shop, arrow } = await prepare(page);
  const press = (name: string) => button(page, name).click();
  const dialog = page.locator(".rm-recorder");
  await click(page, 0, 190);
  await expect(dialog).toHaveAttribute("data-state", "ready");
  await click(page, -360);
  await expect(dialog).toHaveAttribute("data-count", "1");
  await page.waitForTimeout(400);
  await click(page, -180);
  await expect(dialog).toHaveAttribute("data-count", "2");
  await expect(button(page, "Pause")).toBeInViewport();
  await press("Pause");
  await click(page, 360);
  await expect(dialog).toHaveAttribute("data-count", "2");
  await press("Resume");
  await page.waitForTimeout(400);
  await click(page, -360);
  await expect(dialog).toHaveAttribute("data-count", "3");
  await press("Finish");
  await press("Preview take");
  await expect(page.locator(".rm-tour-player:not(.rm-recorder)")).toBeVisible();
  await press("Close tour");
  await press("Use take");
  await press("Undo recording");
  await expect(page.getByLabel("Seconds", { exact: true })).toHaveValue("15");
  await press("Record walkthrough");
  await settleCamera(page);
  await click(page, -360);
  await page.waitForTimeout(400);
  await click(page, -180);
  await press("Finish");
  await press("Use take");
  await page.getByLabel("Highlight caption").first().fill("From store");
  expect(await routes(page, boardId)).toHaveLength(0);
  await press("Save tour");
  await expect(button(page, "Edit Payments")).toBeVisible();
  const [saved] = await routes(page, boardId);
  const step = saved.byId[saved.order[0]];
  expect(step.accents.map((a: { anchor: { widgetId: string } }) => a.anchor.widgetId)).toEqual([shop, arrow]);
  expect(step.captions[0].linkedAccentId).toBe(step.accents[0].id);
});
test.describe("touch recording", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("three taps, tab switch and explicit resume", async ({ page }) => {
    await prepare(page);
    const dialog = page.locator(".rm-recorder");
    for (const x of [-360, 0, 360]) {
      await settleCamera(page);
      const p = await point(page, x);
      await page.touchscreen.tap(p.x, p.y);
      await page.waitForTimeout(350);
    }
    await expect(dialog).toHaveAttribute("data-count", "3");
    await expect(button(page, "Finish")).toBeInViewport();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.deleteProperty(document, "hidden");
    });
    await expect(dialog).toHaveAttribute("data-state", "paused");
    await button(page, "Edit on board").click();
    await button(page, "Return to recording").click();
    await expect(dialog).toHaveAttribute("data-state", "paused");
    await button(page, "Resume").click();
    await button(page, "Finish").click();
    await button(page, "Cancel").click();
    await expect(page.getByLabel("Seconds", { exact: true })).toHaveValue("15");
  });
});
test("draw a region, preserve captions through a shorter take and cancel replacement", async ({ page }) => {
  const { boardId } = await prepare(page);
  const press = (name: string) => button(page, name).click();
  await press("Cancel");
  await press("Add current view");
  await press("Record walkthrough");
  await press("Draw region");
  await settleCamera(page);
  const a = await point(page, -200, -100);
  const b = await point(page, 100, 80);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y);
  await page.mouse.up();
  await expect(page.locator(".rm-recorder")).toHaveAttribute("data-count", "1");
  await press("Finish");
  await press("Use take");
  await page.getByLabel("Seconds", { exact: true }).fill("12");
  await page.getByLabel("Highlight caption").fill("Region text");
  await press("Save tour");
  await press("Edit Payments");
  const [tour] = await routes(page, boardId);
  const step = tour.byId[tour.order[1]];
  expect(step.accents[0].anchor.kind).toBe("region");
  await page.locator(".ta-step").last().click();
  for (const action of ["Cancel", "Extend to 12 s and accept"]) {
    await press("Record walkthrough");
    await press("Choose from list");
    await button(page, "Show object").press("Enter");
    await press("Finish");
    await expect(button(page, "Remove previous captions and accept")).toBeVisible();
    await press(action);
    await expect(page.getByLabel("Seconds", { exact: true })).toHaveValue("12");
  }
  await press("Save tour");
  await expect(button(page, "Edit Payments")).toBeVisible();
  const [after] = await routes(page, boardId);
  expect(after.byId[tour.order[0]]).toEqual(tour.byId[tour.order[0]]);
  const captions = after.byId[tour.order[1]].captions;
  expect(captions[0]).toMatchObject({ text: "Region text", endMs: 12000 });
  expect(captions[0]).not.toHaveProperty("linkedAccentId");
});

test("a colleague keeps their camera and can delete one recorded target", async ({ page, context }) => {
  const { slug, boardId, shop } = await prepare(page);
  const peer = await context.newPage();
  await openBoard(peer, slug);
  await waitForBoardEditor(peer);
  await settleCamera(peer);
  const camera = () => peer.evaluate(() => (window as unknown as { __remo: { camera: unknown } }).__remo.camera);
  const before = await camera();
  await click(page, -360);
  await page.waitForTimeout(360);
  await click(page, 360);
  await expect(page.locator(".rm-recorder")).toHaveAttribute("data-count", "2");
  expect(await camera()).toEqual(before);
  await expect(peer.locator(".rm-recorder")).toHaveCount(0);
  await click(peer, 360);
  await peer.keyboard.press("Delete");
  await peer.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Some targets" })).toBeVisible();
  for (const name of ["Finish", "Use take", "Save tour"]) await button(page, name).click();
  await expect(button(page, "Edit Payments")).toBeVisible();
  const [tour] = await routes(page, boardId);
  expect(tour.byId[tour.order[0]].accents.map((c: { anchor: unknown }) => c.anchor)).toEqual([
    { kind: "widget", widgetId: shop },
    null,
  ]);
});

test("downgrading an editor stops the take and disallows a save", async ({ page, browser }) => {
  const { orgId, boardId, slug } = await register(page, "record-owner");
  await seedObject(page, boardId, { type: "shape", x: 0, y: 0, width: 300, height: 180, content: "Order" });
  const peer = await browser.newPage();
  try {
    const { email } = await register(peer, "record-editor");
    const me = await (await peer.request.get("/api/auth/me")).json();
    const invite = await page.request.post("/api/orgs/" + orgId + "/invitations", { data: { email } });
    const token = new URL((await invite.json()).url).searchParams.get("invite");
    const accepted = await peer.request.post("/api/invitations/accept", { data: { token } });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const grant = async (role: string) => {
      const response = await page.request.post("/api/boards/" + boardId + "/grants", {
        data: { subjectType: "user", subjectId: me.user.id, role },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
    };
    await grant("editor");
    await openBoard(peer, slug);
    await waitForBoardEditor(peer);
    await openDeckPanel(peer);
    for (const label of ["Tours", "New tour", "Add overview", "Record walkthrough"])
      await button(peer, label).click();
    await settleCamera(peer);
    await click(peer, 0);
    await expect(peer.locator(".rm-recorder")).toHaveAttribute("data-state", "active");
    await grant("viewer");
    await expect(peer.locator(".rm-recorder")).toHaveCount(0);
    await expect(peer.getByRole("button", { name: "Save tour", disabled: false })).toHaveCount(0);
    expect(await routes(page, boardId)).toEqual([]);
  } finally {
    await peer.close();
  }
});

test("Russian controls keep the selected effect, support narrow screens and cancel on Escape", async ({
  page,
}, info) => {
  await prepare(page, true);
  const dialog = page.locator(".rm-recorder");
  await click(page, -360);
  await dialog.getByRole("combobox", { name: "Эффект" }).selectOption("blur");
  await page.waitForTimeout(360);
  await click(page, 0);
  await expect(dialog).toHaveAttribute("data-count", "2");
  await page.screenshot({ path: info.outputPath("recorder-ru.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await settleCamera(page);
  for (const name of ["Пауза", "Завершить", "Отмена"]) await expect(button(page, name)).toBeInViewport();
  await page.screenshot({ path: info.outputPath("recorder-phone-ru.png") });
  await button(page, "Завершить").click();
  await button(page, "Посмотреть дубль").click();
  await expect(page.locator(".rm-tour-effect")).toHaveAttribute("data-effect", "blur");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveAttribute("data-state", "review");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Секунды", { exact: true })).toHaveValue("15");
});
