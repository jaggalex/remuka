import { expect, test, type Page } from "@playwright/test";
import { register, openBoard, openDeckPanel, seedConnector, seedObject, settleCamera } from "./helpers";
const btn = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function open(page: Page, ru = false) {
  const { slug, boardId } = await register(page, "timing", { title: ru ? "Путь платежа" : "Payment" });
  const a = await seedObject(page, boardId, {
    type: "shape",
    x: -270,
    y: 0,
    width: 260,
    height: 140,
    content: ru ? "Магазин" : "Store",
  });
  const b = await seedObject(page, boardId, {
    type: "shape",
    x: 270,
    y: 0,
    width: 260,
    height: 140,
    content: ru ? "Банк" : "Bank",
  });
  await seedConnector(page, boardId, a, b);
  await openBoard(page, slug, { template: "empty", lang: ru ? "ru" : "en" });
  await openDeckPanel(page);
  for (const name of ru ? ["Экскурсии", "Новая экскурсия"] : ["Tours", "New tour"]) await btn(page, name).click();
  await page.getByLabel(ru ? "Название экскурсии" : "Tour title", { exact: true }).fill("Test");
  await btn(page, ru ? "Добавить обзор" : "Add overview").click();
  await btn(page, ru ? "Акценты и титры" : "Highlights and captions").click();
  await expect(page.locator(".tm")).toBeVisible();
  return { boardId, slug };
}
async function seek(page: Page, n: number) {
  await page.locator(".tm-tracks input").evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, n);
}
test("pair, move, split, undo and reopen on a saved step", async ({ page }, info) => {
  const { boardId } = await open(page);
  const press = (name: string) => btn(page, name).click({ timeout: 5000 });
  await press("Add highlight");
  await press("Caption for highlight");
  const field = page.getByLabel("Caption text");
  await field.fill("Payment\nrequested");
  await seek(page, 3000);
  await press("Move to cursor");
  const clips = page.locator(".tm-clip");
  await expect(clips.first()).toHaveAttribute("aria-label", /3 – 5/);
  await seek(page, 3700);
  await press("Split and unlink caption");
  await field.fill("Bank receives request");
  await seek(page, 4300);
  await press("Split at cursor");
  await field.fill("Confirmed");
  await expect(clips).toHaveCount(4);
  await press("Undo edit");
  await press("Redo edit");
  await expect(field).toHaveValue("Confirmed");
  await press("Zoom in");
  await press("Done");
  await press("Save tour");
  await press("Edit Test");
  await press("Highlights and captions");
  await expect(clips).toHaveCount(4);
  await expect(clips.first()).toHaveAttribute("aria-label", /3 – 5/);
  await page.getByLabel("End, s", { exact: true }).fill("5.5");
  await page.locator(".tm-fields").getByRole("button").click();
  await expect(clips.first()).toHaveAttribute("aria-label", /3 – 5.5/);
  await press("Undo edit");
  await press("Redo edit");
  await press("Done");
  await press("Save tour");
  await expect(btn(page, "Edit Test")).toBeVisible();
  const data = await (
    await page.request.get("/api/boards/" + boardId + "/tours", { headers: { "X-Remo-Tour-Schema": "2" } })
  ).json();
  const step = data.tours[0].byId[data.tours[0].order[0]];
  expect(step.captions.map((c: { text: string }) => c.text)).toEqual([
    "Payment\nrequested",
    "Bank receives request",
    "Confirmed",
  ]);
  expect(step.accents[0].endMs).toBe(5500);
});
for (const width of [390, 1024, 1440]) {
  test.describe("timeline " + width, () => {
    test.use({ hasTouch: width === 390, viewport: { width, height: 844 } });
    test("edit and preview Russian captions", async ({ page }, info) => {
      await open(page, true);
      const press = (name: string) =>
        width === 390 ? btn(page, name).tap({ timeout: 5000 }) : btn(page, name).click({ timeout: 5000 });
      await press("Добавить акцент");
      await press("Титр к акценту");
      await page.getByLabel("Текст титра").fill("Магазин отправляет запрос в банк.");
      await seek(page, 2000);
      const list = page.getByRole("combobox", { name: "Объект", exact: true });
      const bank = await list.locator("option").filter({ hasText: "Банк" }).first().getAttribute("value");
      if (bank) await list.selectOption(bank);
      await press("Добавить акцент");
      await page.getByRole("combobox", { name: "Эффект" }).selectOption("dim");
      await press("Титр к акценту");
      await page.getByLabel("Текст титра").fill("Банк проверяет платёж.");
      await press("Увеличить шкалу");
      await settleCamera(page);
      await page.screenshot({ path: info.outputPath("timeline-" + width + ".png") });
      await press("Посмотреть с курсора");
      await expect(page.locator(".rm-tour-player:not(.tm)")).toHaveAttribute("data-state", "playing");
      await page.keyboard.press("Escape");
      await press("Готово");
      await press("Сохранить экскурсию");
      await expect(btn(page, "Изменить «Test»")).toBeVisible();
    });
  });
}
test("mouse drag changes a shared cut, gap and undo without altering the next step", async ({ page }) => {
  await open(page);
  const press = (name: string) => btn(page, name).click({ timeout: 4000 });
  await press("Add highlight");
  await press("Caption for highlight");
  await page.getByLabel("Caption text").fill("Linked");
  await seek(page, 2000);
  await press("Add highlight");
  const lane = page.locator('[data-track="accents"]');
  const first = lane.locator(".tm-clip").first();
  const edge = await first.locator("[data-edge=end]").boundingBox();
  const r = await lane.boundingBox();
  const x = edge!.x + edge!.width / 2,
    y = edge!.y + edge!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + r!.width / 15, y);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(first).toHaveAttribute("aria-label", /0 – 2$/);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + r!.width / 15, y, { steps: 5 });
  await page.mouse.up();
  await expect(first).toHaveAttribute("aria-label", /0 – 3$/);
  await expect(lane.locator(".tm-clip").last()).toHaveAttribute("aria-label", /3 – 4$/);
  await expect(page.locator('[data-track="captions"] .tm-clip')).toHaveAttribute("aria-label", /0 – 3$/);
  await page.getByLabel("Leave gap").check();
  await page.getByLabel("End, s", { exact: true }).fill("2.5");
  await page.locator(".tm-fields").getByRole("button").click();
  await expect(first).toHaveAttribute("aria-label", /0 – 2.5$/);
  await expect(lane.locator(".tm-clip").last()).toHaveAttribute("aria-label", /3 – 4$/);
  await press("Undo edit");
  await press("Swap with neighbour");
  await expect(page.locator('[data-track="captions"] .tm-clip')).toHaveAttribute("aria-label", /3 – 4$/);
  await press("Done");
  await press("Highlights and captions");
  await press("Undo edit");
  await expect(first).toHaveAttribute("aria-label", /0 – 3$/);
  await press("Redo edit");
  await press("Unlink caption");
  await press("Delete clip");
  await expect(lane.locator(".tm-clip")).toHaveCount(1);
  const text = page.locator('[data-track="captions"] .tm-clip');
  await text.click();
  await page.getByLabel("Start, s").fill("2.5");
  await page.getByLabel("End, s", { exact: true }).fill("5");
  await page.locator(".tm-fields").getByRole("button").click();
  await expect(text).toHaveAttribute("aria-label", /2.5 – 5$/);
  await press("Delete clip");
  await expect(text).toHaveCount(0);
  await press("Undo edit");
  await page.getByLabel("Step length, s").fill("2");
  await page.locator(".tm-properties form").last().getByRole("button").click();
  await expect(page.getByRole("alert")).toContainText("past the end");
});
test("saved timing survives concurrent edits and a lost response when saving a copy", async ({ page }) => {
  const { boardId } = await open(page);
  const press = (name: string) => btn(page, name).click({ timeout: 5000 });
  const path = "/api/boards/" + boardId + "/tours";
  const headers = {
    "X-Remo-Tour-Schema": "2",
    "X-CSRF-Token": (await (await page.request.get("/api/auth/me")).json()).csrfToken,
  };
  const read = async () => (await (await page.request.get(path, { headers })).json()).tours;
  for (const label of [
    "Add highlight",
    "Done",
    "Save tour",
    "Edit Test",
    "Highlights and captions",
    "Add caption",
  ])
    await press(label);
  await page.getByLabel("Caption text").fill("My text");
  await press("Done");
  const [base] = await read();
  const saved = await page.request.post(path, {
    headers,
    data: { action: "save", requestId: crypto.randomUUID(), tour: { ...base, title: "Peer" } },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await press("Save tour");
  await expect(btn(page, "Save a copy")).toBeVisible();
  const sent: string[] = [];
  await page.route("**" + path, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(route.request().postDataJSON().requestId);
    if (sent.length > 1) return route.continue();
    const res = await route.fetch();
    expect(res.ok()).toBeTruthy();
    await route.abort("failed");
  });
  await press("Save a copy");
  await expect(page.locator(".ta-notice")).toBeVisible();
  await press("Save tour");
  await expect(btn(page, "Edit Test (copy)")).toBeVisible();
  const list = await read();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(list).toHaveLength(2);
  const copy = list.find((v: { title: string }) => v.title === "Test (copy)");
  expect(copy.byId[copy.order[0]].captions[0].text).toBe("My text");
});
test("replace two references to a deleted line, preview a new frame, undo each and retire the old link", async ({
  page,
}) => {
  const { slug, boardId } = await register(page, "repair");
  const shape = (x: number) =>
    seedObject(page, boardId, { type: "shape", x, y: 0, width: 160, height: 120, content: "Stage " + x });
  const frame = await seedObject(page, boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 1200,
    height: 600,
    title: "New scene",
  });
  const a = await shape(-350),
    b = await shape(0),
    c = await shape(350);
  const old = await seedConnector(page, boardId, a, b);
  const replacement = await seedConnector(page, boardId, b, c);
  const path = "/api/boards/" + boardId;
  const headers = {
    "X-Remo-Tour-Schema": "2",
    "X-CSRF-Token": (await (await page.request.get("/api/auth/me")).json()).csrfToken,
  };
  const read = async () => (await (await page.request.get(path + "/tours", { headers })).json()).tours;
  for (const title of ["Story", "Other"]) {
    const steps = [0, 1].map(() => ({
      stepId: crypto.randomUUID(),
      target: { kind: "overview" },
      title: "",
      caption: "",
      durationMs: 5000,
      captions: [],
      accents: [
        {
          id: crypto.randomUUID(),
          effect: "outline",
          startMs: 0,
          endMs: 1000,
          anchor: { kind: "widget", widgetId: old },
        },
      ],
    }));
    const res = await page.request.post(path + "/tours", {
      headers,
      data: {
        action: "save",
        requestId: crypto.randomUUID(),
        tour: {
          schema: 2,
          tourId: crypto.randomUUID(),
          revision: null,
          title,
          goal: "",
          locale: "en",
          order: steps.map((s) => s.stepId),
          byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
        },
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  const before = await read();
  const deleted = await page.request.post(path + "/commands", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { command: "board.item.delete", input: { id: old } },
  });
  expect(deleted.ok(), await deleted.text()).toBeTruthy();
  await openBoard(page, slug, { template: "empty" });
  await openDeckPanel(page);
  const press = (name: string) => btn(page, name).click({ timeout: 5000 });
  for (const label of ["Tours", "Edit Story", "Highlights and captions"]) await press(label);
  const replace = async () => {
    await page.getByRole("combobox", { name: "Object", exact: true }).selectOption(replacement);
    await press("Replace in all tour highlights (2)");
    await expect(page.locator(".tm-properties")).toContainText("Affected steps 1, 2");
  };
  await replace();
  await press("Preview replacement · 2");
  await expect(page.locator(".rm-tour-player:not(.tm)")).toHaveAttribute("data-state", "paused");
  await page.keyboard.press("Escape");
  await press("Confirm replacement");
  await press("Undo edit");
  await replace();
  await press("Confirm replacement");
  await press("Replace frame");
  await press("Preview replacement · 1");
  await page.keyboard.press("Escape");
  await press("Confirm replacement");
  await press("Undo edit");
  await press("Redo edit");
  await press("Done");
  await press("Save tour");
  await expect(btn(page, "Edit Story")).toBeVisible();
  const after = await read();
  expect(after[1]).toEqual(before[1]);
  expect(after[0].order[0]).not.toBe(before[0].order[0]);
  expect(after[0].byId[before[0].order[0]]).toBeUndefined();
  expect(after[0].byId[after[0].order[0]].target.widgetId).toBe(frame);
  for (const key of after[0].order) expect(after[0].byId[key].accents[0].anchor.widgetId).toBe(replacement);
});
for (const width of [390, 1024, 1440]) {
  test("record, edit on keyboard and play with reduced motion at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      const ok = CSS.supports.bind(CSS);
      CSS.supports = (property: string, value?: string) =>
        property.includes("backdrop-filter") ? false : value === undefined ? ok(property) : ok(property, value);
    });
    await open(page);
    const press = (name: string) => btn(page, name).click({ timeout: 5000 });
    for (const label of [
      "Done",
      "Record walkthrough",
      "Choose from list",
      "Show object",
      "Finish",
      "Use take",
      "Highlights and captions",
    ])
      await press(label);
    await page.getByRole("combobox", { name: "Effect", exact: true }).selectOption("blur");
    await expect(page.locator(".tm-properties")).toContainText("Blur unavailable");
    await press("Caption for highlight");
    await page.getByLabel("Caption text").fill("Long caption\n" + "Line\n".repeat(36));
    await page.getByLabel("Step length, s").fill("8");
    await press("Done");
    await expect(page.locator(".tm-properties")).toContainText("Apply the timing");
    await page.getByLabel("Step length, s").press("Enter");
    await seek(page, 3000);
    await press("Add caption");
    await page.getByLabel("Caption text").fill("short");
    await press("Done");
    await press("Save tour");
    await press("Play Test");
    const player = page.locator(".rm-tour-player");
    await page.keyboard.press("Space");
    await expect(player).toHaveAttribute("data-state", "paused");
    const move = async (n: number) =>
      page.locator(".rm-tour-seek").evaluate((el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, n);
    await move(0);
    await expect(page.locator(".rm-tour-shade")).toHaveAttribute("data-blur", "false");
    const camera = () => page.evaluate(() => (window as unknown as { __remo: { camera: unknown } }).__remo.camera);
    await settleCamera(page);
    const before = await camera();
    const copy = page.locator(".rm-tour-copy");
    await expect(copy.locator("p")).toContainText("Long caption");
    expect(
      await copy.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop > 0;
      }),
    ).toBe(true);
    await move(3000);
    await expect(copy.locator("p")).toHaveText("short");
    await settleCamera(page);
    expect(await camera()).toEqual(before);
    expect(await copy.evaluate((el) => el.scrollTop)).toBe(0);
  });
}
