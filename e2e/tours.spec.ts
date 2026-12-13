import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  addSticky,
  setAccountTheme,
  openBoardMenu,
  ensureProperties,
  openFold,
  freshBoard,
  openDeckPanel,
  settleCamera,
  waitForBoardEditor,
} from "./helpers";
import type { Tour, TourStep } from "../apps/web/src/tourTypes";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const camera = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number } } }).__remo.camera,
  );
async function openTours(page: Page) {
  await openDeckPanel(page);
  await button(page, "Tours").click();
  await expect(page.locator(".tour-editor")).toBeVisible();
}
async function list(page: Page, boardId: string): Promise<Tour[]> {
  const result = await page.request.get("/api/boards/" + boardId + "/tours");
  expect(result.status()).toBe(200);
  return (await result.json()).tours;
}
async function write(page: Page, boardId: string, tour: Tour): Promise<Tour> {
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const result = await page.request.post("/api/boards/" + boardId + "/tours", {
    headers: { "X-CSRF-Token": csrfToken },
    data: { action: "save", tour, requestId: randomUUID() },
  });
  expect(result.status(), await result.text()).toBe(200);
  return (await result.json()).tour;
}
function lesson(): Tour {
  const steps = Array.from(
    { length: 5 },
    (_, i): TourStep => ({
      stepId: randomUUID(),
      title: "Scene " + (i + 1),
      caption: "Explore",
      seconds: [10, 14, 16, 20, 15][i]!,
      target: { kind: "rect", x: i * 200, y: i * 150, w: 600, h: 420 },
    }),
  );
  return {
    schema: 1,
    tourId: randomUUID(),
    title: "Lesson",
    goal: "",
    revision: null,
    locale: "en",
    order: steps.map((s) => s.stepId),
    byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
  };
}

function observeModelCalls(page: Page) {
  const calls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (!["fetch", "xhr", "eventsource", "ping"].includes(request.resourceType())) return;
    // The room polls its assigned agent and permissions. This exact GET only reads metadata.
    if (request.method() === "GET" && /^\/api\/boards\/[^/]+\/agent$/.test(path)) return;
    if (/agent|inference|completions|\/ai\/|\/responses/i.test(path)) calls.push(request.method() + " " + path);
  });
  return calls;
}

test("two room tours survive reload, keep the deck, and reject a conflicting edit", async ({ page }) => {
  const { boardId } = await freshBoard(page, "tour-edit");
  const id = await addSticky(page);
  await openTours(page);
  await button(page, "New tour").click();
  await page.getByLabel("Tour title", { exact: true }).fill("Newcomer");
  await page.getByLabel("Goal", { exact: true }).fill("Find your first task");
  await expect(page.getByLabel("Tour title", { exact: true })).toHaveValue("Newcomer");
  await expect(page.getByLabel("Goal", { exact: true })).toHaveValue("Find your first task");
  await button(page, "Add overview").click();
  await button(page, "Add selection").click();
  await page.getByLabel("Step title", { exact: true }).fill("First task");
  await page.getByLabel("Caption", { exact: true }).fill("Open this card");
  await page.getByLabel("Seconds", { exact: true }).fill("25");
  await page.getByLabel("Show pointer", { exact: true }).check();
  await button(page, "Add current view").click();
  await button(page, "Duplicate step").click();
  await button(page, "Move up").click();
  await button(page, "Replace target").click();
  await button(page, "Replace with overview").click();
  await button(page, "Delete step").click();
  await button(page, "Save tour").click();
  await expect(button(page, "Play Newcomer")).toBeVisible();
  const [saved] = await list(page, boardId);
  expect(saved!.order).toHaveLength(3);
  expect(saved!.byId[saved!.order[1]!]).toMatchObject({
    title: "First task",
    seconds: 25,
    caption: "Open this card",
    point: id,
    target: { kind: "widget", widgetId: id },
  });
  await button(page, "From presentation").click();
  await page.getByLabel("Tour title", { exact: true }).fill("Customer");
  await button(page, "Save tour").click();
  await expect(button(page, "Play Customer")).toBeVisible();
  await page.reload();
  await waitForBoardEditor(page);
  await openTours(page);
  await expect(button(page, "Play Customer")).toBeVisible();
  await button(page, "Edit Newcomer").click();
  await page.getByLabel("Tour title", { exact: true }).fill("My edit");
  await write(page, boardId, { ...saved!, title: "Other edit" });
  await button(page, "Save tour").click();
  await expect(page.locator(".tour-editor")).toContainText("Someone changed");
  expect((await list(page, boardId)).map((x) => x.title).sort()).toEqual(["Customer", "Other edit"]);
  await page.reload();
  await waitForBoardEditor(page);
  await openDeckPanel(page);
  await expect(page.locator(".deck-count")).toHaveText("2 slides");
  await button(page, "Present").click();
  await expect(page.locator(".deck-stage-bar")).toBeVisible();
});

test("a personal tour follows a stable link without moving another tab", async ({ page, context }) => {
  const { boardId, slug } = await freshBoard(page, "tour-link");
  const tour = await write(page, boardId, lesson());
  await settleCamera(page);
  const before = await camera(page);
  const viewer = await context.newPage();
  await viewer.emulateMedia({ reducedMotion: "reduce" });
  const calls = observeModelCalls(viewer);
  await viewer.goto("/r/" + slug + "?lang=en&tour=" + tour.tourId + "&step=" + tour.order[2]);
  const player = viewer.locator(".rm-tour-player");
  await expect(player).toHaveAttribute("data-step-id", tour.order[2]!);
  await settleCamera(viewer);
  const direct = await camera(viewer);
  await viewer.keyboard.press("ArrowLeft");
  await expect(player).toHaveAttribute("data-step-id", tour.order[1]!);
  await button(viewer, "Next step").click();
  await expect.poll(() => camera(viewer)).toEqual(direct);
  await viewer.mouse.move(420, 320);
  await viewer.mouse.wheel(0, 180);
  await expect(player).toHaveAttribute("data-state", "exploring");
  await button(viewer, "Return to step").click();
  await expect.poll(() => camera(viewer)).toEqual(direct);
  await viewer.evaluate(() => {
    // Simulate the visibility signal in headless Chromium, which keeps all tabs foreground.
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "hidden");
  });
  await expect(player).toHaveAttribute("data-state", "paused");
  await viewer.keyboard.press("Escape");
  await expect(player).toHaveCount(0);
  expect(await camera(page)).toEqual(before);
  expect(calls).toEqual([]);
  expect(await list(page, boardId)).toEqual([tour]);
});

test("five scenes play offline in 75 active seconds with no inference", async ({ page, context }) => {
  test.setTimeout(110_000);
  const { boardId } = await freshBoard(page, "tour-timing");
  await write(page, boardId, lesson());
  await openTours(page);
  await expect(button(page, "Play Lesson")).toBeVisible();
  const calls = observeModelCalls(page);
  await button(page, "Play Lesson").click();
  const player = page.locator(".rm-tour-player");
  await expect(player).toHaveAttribute("data-state", "playing");
  const elapsed = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const start = performance.now();
        const root = document.querySelector(".rm-tour-player")!;
        const observer = new MutationObserver(() => {
          if (root.getAttribute("data-state") === "ended") {
            observer.disconnect();
            resolve(performance.now() - start);
          }
        });
        observer.observe(root, { attributes: true, attributeFilter: ["data-state"] });
      }),
  );
  await context.setOffline(true);
  try {
    const ms = await elapsed;
    console.log("Tour elapsed ms", ms);
    expect(Math.abs(ms - 75000)).toBeLessThanOrEqual(1000);
    expect(calls).toEqual([]);
  } finally {
    await context.setOffline(false);
  }
});

test("a phone opens the saved route, can explore and resume using touch", async ({ browser, page }) => {
  const { boardId, slug } = await freshBoard(page, "tour-phone");
  const tour = await write(page, boardId, lesson());
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    locale: "en-US",
  });
  try {
    const mobile = await phone.newPage();
    await mobile.goto("/r/" + slug + "?lang=en&tour=" + tour.tourId);
    const player = mobile.locator(".rm-tour-player");
    await expect(player).toHaveAttribute("data-state", "playing");
    await button(mobile, "Pause").tap();
    await button(mobile, "Next step").tap();
    await expect(player).toHaveAttribute("data-step-id", tour.order[1]!);
    const cdp = await phone.newCDPSession(mobile);
    for (const [i, y] of [200, 235, 270].entries()) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: [{ x: 188, y }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(player).toHaveAttribute("data-state", "exploring");
    await button(mobile, "Return to step").tap();
    await button(mobile, "Close tour").tap();
    await expect(player).toHaveCount(0);
    await openTours(mobile);
    await button(mobile, "Edit Lesson").tap();
    await expect(mobile.getByLabel("Tour title", { exact: true })).toHaveValue("Lesson");
    expect(await mobile.locator(".tour-editor").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  } finally {
    await phone.close();
  }
});

test("two routes reflect a renamed object and guide the author through a missing target", async ({ page }) => {
  const { boardId } = await freshBoard(page, "tour-repair");
  const id = await addSticky(page);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  for (const title of ["Intro", "Decisions"]) {
    const tour = lesson();
    const first = tour.byId[tour.order[0]!]!;
    first.target = { kind: "widget", widgetId: id };
    first.caption = title;
    await write(page, boardId, { ...tour, title });
  }
  await ensureProperties(page);
  await openFold(page, "Name and link");
  await page.locator(".inspector").getByLabel("Name").fill("Renamed object");
  await page.keyboard.press("Enter");
  await openTours(page);
  for (const title of ["Intro", "Decisions"]) {
    await button(page, "Edit " + title).click();
    await expect(page.locator(".ta-list")).toContainText("Renamed object");
    await expect(page.getByLabel("Caption", { exact: true })).toHaveValue(title);
    await button(page, "Back to tours").click();
  }
  await button(page, "Edit Intro").click();
  await button(page, "Collapse to select objects on the board").click();
  await page.keyboard.press("Delete");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await button(page, "Resume editing").click();
  await expect(page.locator(".ta-notice")).toContainText("Step 1. Replace");
  await expect(button(page, "Save tour")).toBeDisabled();
  await button(page, "Replace target").click();
  await button(page, "Replace with overview").click();
  await button(page, "Save tour").click();
  await expect(button(page, "Edit Intro")).toBeVisible();
});

test("Russian authoring at 1024px in dark mode keeps the preview and link usable", async ({ page, context }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const { boardId, slug } = await freshBoard(page, "tour-ru", { title: "План команды" });
  await setAccountTheme(page, "dark", "ru");
  await page.goto("/r/" + slug + "?lang=ru");
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  await openDeckPanel(page);
  await button(page, "Экскурсии").click();
  await button(page, "Из презентации").click();
  await page.getByLabel("Название экскурсии", { exact: true }).fill("Передача задач");
  await page.getByLabel("Цель", { exact: true }).fill("Выбрать первую задачу на неделю");
  await page.getByLabel("Заголовок шага", { exact: true }).fill("С чего начать");
  await page
    .getByLabel("Пояснение", { exact: true })
    .fill("Выберите свободную задачу в первой колонке и перенесите её в работу.");
  await button(page, "Сохранить экскурсию").click();
  await button(page, "Изменить «Передача задач»").click();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await button(page, "Скопировать ссылку на шаг").click();
  const [tour] = await list(page, boardId);
  const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(url.searchParams.get("tour")).toBe(tour!.tourId);
  expect(url.searchParams.get("step")).toBe(tour!.order[0]);
  await button(page, "Проверить").click();
  await button(page, "Пауза").click();
  await settleCamera(page);
  await expect(page.locator(".rm-tour-player")).toContainText("С чего начать");
  await button(page, "Закрыть экскурсию").click();
  await expect(page.getByLabel("Название экскурсии", { exact: true })).toHaveValue("Передача задач");
});

test("restoring a tour backup replaces routes and refreshes the list", async ({ page }) => {
  const { boardId } = await freshBoard(page, "tour-backup");
  const saved = await write(page, boardId, lesson());
  const backup = await page.request.get("/api/boards/" + boardId + "/backup");
  expect(backup.status()).toBe(200);
  const data = await backup.body();
  expect(JSON.parse(data.toString()).version).toBe(4);
  await write(page, boardId, { ...lesson(), title: "Remove this route" });
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^Export/ }).click();
  const dialog = page.locator(".export-dialog");
  await dialog.locator(".export-import summary").click();
  await dialog.locator(".export-import input[type=file]").setInputFiles({
    name: "lesson.remuka-backup.json",
    mimeType: "application/json",
    buffer: data,
  });
  await expect(dialog.locator(".export-import-confirm")).toContainText("replace all current tours");
  await button(page, "Replace the room").click();
  await expect(page.locator(".canvas-notice")).toContainText("restored from the backup");
  await openTours(page);
  await expect(button(page, "Play Lesson")).toBeVisible();
  await expect(button(page, "Play Remove this route")).toHaveCount(0);
  const routes = await list(page, boardId);
  expect(routes).toHaveLength(1);
  expect(routes[0]!.tourId).not.toBe(saved.tourId);
});
