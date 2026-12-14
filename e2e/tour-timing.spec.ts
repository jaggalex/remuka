import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { register, seedObject, seedConnector, settleCamera } from "./helpers";

test("timed team playback seeks in both directions without changing the shared scene", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { boardId, slug } = await register(page, "timed-show", { title: "Путь платежа" });
  const frame = await seedObject(page, boardId, {
    type: "frame", x: 0, y: 0, width: 1150, height: 490, title: "Платёжный шлюз",
  });
  const box = (x: number, content: string) => seedObject(page, boardId, {
    type: "shape", x, y: 0, width: 260, height: 150, parentId: frame, content,
  });
  const store = await box(-370, "Магазин");
  const gateway = await box(0, "Платёжный шлюз");
  const bank = await box(370, "Банк");
  const edge = await seedConnector(page, boardId, store, gateway);
  await seedConnector(page, boardId, gateway, bank);
  const accent = (widgetId: string, effect: string, startMs: number, endMs: number) =>
    ({ id: randomUUID(), anchor: { kind: "widget", widgetId }, effect, startMs, endMs });
  const base = { caption: "Проследим один платёж.", accents: [], captions: [], durationMs: 10000 };
  const steps = [
    { ...base, durationMs: 8000, stepId: randomUUID(), target: { kind: "overview" }, title: "Обзор" },
    {
      ...base, stepId: randomUUID(), target: { kind: "widget", widgetId: frame }, title: "От заказа до оплаты",
      accents: [accent(store, "outline", 0, 2000), accent(edge, "dim", 2000, 4000),
        accent(bank, "reveal", 4000, 6000), accent(store, "blur", 6000, 9000)],
      captions: [
        { id: randomUUID(), startMs: 0, endMs: 4000, text: "Магазин отправляет запрос через шлюз." },
        { id: randomUUID(), startMs: 4000, endMs: 9000, text: "Банк проверяет платёж.\nМагазин получает подтверждение." },
      ],
    },
    { ...base, durationMs: 5100, stepId: randomUUID(), target: { kind: "widget", widgetId: store }, title: "Результат",
      accents: [{ id: randomUUID(), anchor: null, effect: "outline", startMs: 0, endMs: 1000 }] },
  ];
  const tourId = randomUUID();
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const saved = await page.request.post("/api/boards/" + boardId + "/tours", {
    headers: { "X-CSRF-Token": csrfToken, "X-Remo-Tour-Schema": "2" },
    data: {
      action: "save", requestId: randomUUID(),
      tour: {
        schema: 2, tourId, revision: null, title: "Путь платежа", locale: "ru", goal: "",
        order: steps.map(s => s.stepId), byId: Object.fromEntries(steps.map(s => [s.stepId, s])),
      },
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await page.goto("/r/" + slug + "?lang=ru&tour=" + tourId);
  const player = page.locator(".rm-tour-player");
  await expect(player).toHaveAttribute("data-step-id", steps[0]!.stepId);
  await page.keyboard.press("Space");
  const seek = (ms: number) => page.locator(".rm-tour-seek").evaluate((el, ms) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(ms));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, ms);
  const effect = page.locator(".rm-tour-effect");
  const canvas = page.locator("canvas.layer.board");
  const painted = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL());
  await seek(steps[0]!.durationMs + 100);
  await expect(effect).toHaveAttribute("data-effect", "outline");
  await expect(player).toHaveAttribute("data-hidden-count", "2");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settleCamera(page);
  const before = await painted();
  const caption = page.locator(".rm-tour-copy p");
  await expect(caption).toHaveText("Магазин отправляет запрос через шлюз.");
  const height = await page.locator(".rm-tour-controls").evaluate(el => el.clientHeight);
  await seek(steps[0]!.durationMs + 3900);
  await expect(effect).toHaveAttribute("data-effect", "dim");
  await seek(steps[0]!.durationMs + 4000);
  await expect(effect).toHaveAttribute("data-effect", "reveal");
  await expect(player).toHaveAttribute("data-hidden-count", "0");
  await expect(caption).toContainText("Банк проверяет платёж.");
  await expect.poll(async () => (await painted()) !== before).toBe(true);
  expect(await page.locator(".rm-tour-controls").evaluate(el => el.clientHeight)).toBe(height);
  await seek(steps[0]!.durationMs + 6500);
  await expect(effect).toHaveAttribute("data-effect", "blur");
  await expect(page.locator(".rm-tour-shade")).toHaveAttribute("data-blur", "true");
  await seek(steps[0]!.durationMs + 1900);
  await expect.poll(async () => (await painted()) === before).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await seek(steps[0]!.durationMs + 6500);
  await expect(caption).toContainText("Банк проверяет платёж.");
  await expect(page.locator(".rm-tour-seek")).toBeInViewport();
  await expect(page.getByRole("button", { name: "Продолжить" })).toBeInViewport();
  await seek(steps[0]!.durationMs + 10000);
  await expect(player).toHaveAttribute("data-state", "paused");
  await page.getByRole("button", { name: "Пропустить акцент" }).click();
  await expect(player).toHaveAttribute("data-state", "playing");
  await page.keyboard.press("Escape");
  await expect(player).toHaveCount(0);
  await expect(page.locator("canvas.layer.overlay")).toBeVisible();
});
