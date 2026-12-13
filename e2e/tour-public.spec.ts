import { readFile } from "node:fs/promises";
import { MAIL_FILE } from "./ports";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { register, PASSWORD, openBoard, openDeckPanel, seedNote, waitForBoardEditor } from "./helpers";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function confirm(page: Page, name: string) {
  await button(page, name).click();
  await page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
}

async function setup(page: Page) {
  const { boardId, slug } = await register(page, "publisher");
  const widgetId = await seedNote(page, boardId, { x: 0, y: 0 }, undefined, "First day");
  await seedNote(page, boardId, { x: 25, y: 20 }, undefined, "Hidden marker");
  const order = [randomUUID(), randomUUID()];
  const steps = order.map((stepId, i) => ({
    stepId,
    title: i ? "Second scene" : "Start here",
    caption: "Explore the board",
    seconds: 15,
    target: i ? { kind: "widget", widgetId } : { kind: "rect", x: -100, y: -100, w: 500, h: 500 },
  }));
  const tour = {
    schema: 1,
    tourId: randomUUID(),
    title: "Route",
    goal: "Find the starting point",
    revision: null,
    locale: "en",
    order,
    byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
  };
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const saved = await page.request.post("/api/boards/" + boardId + "/tours", {
    headers: { "X-CSRF-Token": csrfToken },
    data: { action: "save", tour, requestId: randomUUID() },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await openBoard(page, slug, { template: "empty" });
  await waitForBoardEditor(page);
  await openDeckPanel(page);
  await button(page, "Tours").click();
  await button(page, "Share Route").click();
  await confirm(page, "Enable publishing");
  return { boardId, widgetId, tour: (await saved.json()).tour };
}

test("review a frozen selection, register at step two, copy, revoke live and on reload", async ({
  page,
  browser,
}) => {
  const { boardId, widgetId, tour } = await setup(page);
  await page.getByLabel("Allow a copy").check();
  await button(page, "Review contents").click();
  const panel = page.locator(".tour-publish");
  await expect(panel).toContainText("First day");
  await expect(panel).toContainText(tour.goal);
  await expect(panel).toContainText("Second scene");
  await expect(panel).not.toContainText("Hidden marker");
  await expect(button(page, "Create link")).toBeDisabled();
  await button(page, "View as guest").click();
  await expect(page.locator(".rm-tour-player")).toBeVisible();
  await button(page, "Close tour").click();
  await page.getByLabel("I checked the contents and tour text").check();
  await button(page, "Create link").click();
  const link = page.getByLabel("Guest link", { exact: true });
  const cover = await link.inputValue();
  await page.getByLabel("Start at", { exact: true }).selectOption({ index: 2 });
  const deep = await link.inputValue();
  expect(deep).toContain("&step=");
  const context = await browser.newContext({ locale: "en-US" });
  try {
    const guest = await context.newPage();
    const sockets: string[] = [];
    guest.on("websocket", (ws) => {
      if (new URL(ws.url()).pathname !== "/") sockets.push(ws.url());
    });
    const opening = guest.waitForResponse((r) => r.url().endsWith("/open"));
    await guest.goto(cover);
    const data = await (await opening).text();
    expect(data).toContain("First day");
    for (const privateText of ["Hidden marker", boardId, widgetId, tour.tourId])
      expect(data).not.toContain(privateText);
    await expect(guest.locator(".guest-cover")).toContainText(tour.goal);
    await expect(button(guest, "My questions")).toHaveCount(0);
    await expect(guest.locator(".guest-cover")).toContainText("2 steps · 0:30");

    await button(guest, "Start tour").click();
    await expect(guest.locator(".rm-tour-player")).toContainText("Start here");
    await guest.goto(deep);
    await expect(guest.locator(".rm-tour-player")).toContainText("Second scene");

    expect(sockets).toEqual([]);
    await button(guest, "Make a copy").click();
    await button(guest, "Back to tour").click();
    await expect(guest.locator(".rm-tour-player")).toContainText("Second scene");
    const recipient = await context.newPage();
    await recipient.goto(deep);
    await button(recipient, "Make a copy").click();
    await button(recipient, "Create account").click();
    await recipient.locator("input[type=email]").fill("reader-" + randomUUID().slice(0, 16) + "@example.com");
    await recipient.locator("input[type=password]").fill(PASSWORD);
    await recipient.locator("button[type=submit]").click();
    await button(recipient, "Create room").click();
    await expect(recipient).toHaveURL(/\/r\/.+\?tour=.+&step=/);
    await expect(recipient.locator(".rm-tour-player")).toContainText("Second scene");
    await confirm(page, "Revoke link");
    await expect(guest.locator(".guest-unavailable")).toBeVisible({ timeout: 12000 });
    await expect(guest.locator("canvas")).toHaveCount(0);
    await guest.reload();
    await expect(guest.locator(".guest-unavailable")).toBeVisible();
    await recipient.reload();
    await expect(recipient.locator(".rm-tour-player")).toContainText("Second scene");
  } finally {
    await context.close();
  }
});

test("view-only mobile guest loses the canvas offline and the previous URL on replacement", async ({
  page,
  browser,
}) => {
  await setup(page);
  async function issue(label: string) {
    await button(page, "Review contents").click();
    await page.getByLabel("I checked the contents and tour text").check();
    await button(page, label).click();
    return page.getByLabel("Guest link", { exact: true }).inputValue();
  }
  const first = await issue("Create link");
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const guest = await context.newPage();
    await guest.goto(first);
    await button(guest, "Start tour").tap();
    await expect(guest.locator(".rm-tour-player")).toBeVisible();
    await expect(button(guest, "Make a copy")).toHaveCount(0);
    await context.setOffline(true);
    await expect(guest.locator(".guest-unavailable")).toBeVisible();
    await expect(guest.locator("canvas")).toHaveCount(0);
    await context.setOffline(false);
    await button(guest, "Try again").tap();
    await expect(guest.locator(".rm-tour-player")).toBeVisible();
    await button(page, "Back to tours").click();
    await button(page, "Share Route").click();
    const replacement = await issue("Replace link");
    expect(replacement).not.toBe(first);
    await expect(guest.locator(".guest-unavailable")).toBeVisible({ timeout: 12000 });
    await guest.goto(replacement);
    await expect(guest.locator(".guest-cover")).toBeVisible();
    await expect(button(guest, "Make a copy")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Russian guest release stays frozen and the owner can close it from Guest links", async ({
  page,
  browser,
}) => {
  const { boardId, slug } = await register(page, "ru-pub", { title: "Экскурсии в Ремуке" });
  const notes = ["Выберите объекты", "Проверьте показ", "Поделитесь ссылкой"];
  const captions = [
    "Выделите стикер или фрейм и добавьте шаг. Соседние объекты останутся в комнате.",
    "Проверьте текст шагов и посмотрите экскурсию глазами гостя.",
    "Отправьте ссылку на обложку или сразу на нужный шаг.",
  ];
  const steps = [];
  for (const [i, title] of notes.entries()) {
    const widgetId = await seedNote(
      page,
      boardId,
      { x: i * 240, y: i === 1 ? 90 : 0 },
      { width: 210, height: 190 },
      title,
    );
    steps.push({
      stepId: randomUUID(),
      title,
      caption: captions[i],
      seconds: 15,
      target: { kind: "widget", widgetId },
      point: widgetId,
    });
  }
  const tour = {
    schema: 1,
    tourId: randomUUID(),
    title: "Как показать часть доски",
    goal: "За три шага подготовим экскурсию для гостя.",
    revision: null,
    locale: "ru",
    order: steps.map((s) => s.stepId),
    byId: Object.fromEntries(steps.map((s) => [s.stepId, s])),
  };
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const save = async (value: object) => {
    const result = await page.request.post("/api/boards/" + boardId + "/tours", {
      headers: { "X-CSRF-Token": csrfToken },
      data: { action: "save", tour: value, requestId: randomUUID() },
    });
    expect(result.status(), await result.text()).toBe(200);
    return (await result.json()).tour;
  };
  const saved = await save(tour);
  await openBoard(page, slug, { template: "empty", lang: "ru" });
  await openDeckPanel(page);
  await button(page, "Экскурсии").click();
  await button(page, "Поделиться «" + tour.title + "»").click();
  await confirm(page, "Разрешить публикации");
  await page.getByLabel("Разрешить создать копию").check();
  await page.getByLabel("Разрешить вопросы").check();
  await button(page, "Проверить состав").click();
  await page.getByLabel("Я проверил состав и текст экскурсии").check();
  await button(page, "Создать ссылку").click();
  const url = await page.getByLabel("Гостевая ссылка", { exact: true }).inputValue();
  await save({ ...saved, title: "Изменённый черновик" });
  const guest = await browser.newPage({ locale: "ru-RU", reducedMotion: "reduce" });
  try {
    await guest.goto(url);
    await expect(guest.locator(".guest-cover")).toContainText(tour.title);
    await expect(guest.locator(".guest-cover")).not.toContainText("Изменённый черновик");
    await button(guest, "Начать экскурсию").click();
    await expect(guest.locator(".rm-tour-player")).toContainText(captions[0]!);
    const pointer = guest.locator(".rm-tour-pointer");
    await expect(pointer).toBeVisible();
    const viewport = guest.viewportSize()!;
    await expect.poll(async () => (await pointer.boundingBox())?.x).toBeGreaterThan(viewport.width / 2);
    await button(guest, "Задать вопрос").click();
    const question = "Если я выберу фрейм, будут ли видны все стикеры внутри?";
    const answer =
      "Гость увидит название фрейма. Добавьте нужные стикеры отдельными шагами и проверьте состав перед отправкой.";
    await guest.getByRole("textbox", { name: "Вопрос", exact: true }).fill(question);
    await guest.getByLabel("Имя (необязательно)").fill("Елена");
    await button(guest, "Отправить вопрос").click();
    await expect(guest.locator(".tf-thread")).toContainText(question);
    await button(page, "К экскурсиям").click();
    await button(page, "Вопросы гостей").click();
    await button(page, question).click();
    await page.getByRole("textbox", { name: "Ответ", exact: true }).fill(answer);
    await button(page, "Ответить гостю").click();
    await expect(page.locator(".tf-thread")).toContainText(answer);
    await guest.goto(url);
    await button(guest, "Мои вопросы").click();
    await button(guest, question).click();
    await expect(guest.locator(".tf-thread")).toContainText(answer);
    await button(guest, "Открыть исходный шаг").click();
    await expect(guest.locator(".rm-tour-player")).toContainText(captions[0]!);
    await button(guest, "Закрыть экскурсию").click();
    await register(guest, "reader");
    // A sign-in followed by a sign-out in another tab cannot revive anonymous threads.
    const loggedOut = await guest.request.post("/api/auth/logout");
    expect(loggedOut.ok()).toBeTruthy();
    await guest.reload();
    await button(guest, "Мои вопросы").click();
    await expect(guest.locator(".tf-panel")).toContainText("В этом браузере ещё нет вопросов");
    await expect(guest.locator(".tf-panel")).not.toContainText(question);
    await button(page, "К вопросам").click();
    await button(page, "К экскурсиям").click();
    await button(page, "Гостевые ссылки").click();
    await confirm(page, "Отключить публикации");
    await expect(guest.locator(".guest-unavailable")).toBeVisible({ timeout: 12000 });
  } finally {
    await guest.close();
  }
});

async function guestLink(page: Page) {
  const source = await setup(page);
  await page.getByLabel("Allow questions").check();
  await button(page, "Review contents").click();
  await page.getByLabel("I checked the contents and tour text").check();
  await button(page, "Create link").click();
  const link = page.getByLabel("Guest link", { exact: true });
  await expect(link).toBeVisible();
  await page.getByLabel("Start at", { exact: true }).selectOption({ index: 2 });
  return { ...source, url: await link.inputValue() };
}

async function letter(email: string, needle: string) {
  let value = "";
  await expect
    .poll(
      async () => {
        const content = await readFile(MAIL_FILE, "utf8").catch(() => "");
        for (const line of content.split("\n").filter(Boolean)) {
          try {
            const row = JSON.parse(line);
            if (row.to === email && row.text.includes(needle)) value = row.text;
          } catch {
            /* the test mailbox can still be appending the last line */
          }
        }
        return Boolean(value);
      },
      { timeout: 18000 },
    )
    .toBe(true);
  return value;
}

test("guest questions stay private on one step, contact is optional, manager can answer and erase the closed release", async ({
  page,
  browser,
}) => {
  test.setTimeout(85000);
  const { url, boardId, tour } = await guestLink(page);
  const first = await browser.newPage({ locale: "en-US" });
  const second = await browser.newPage({
    locale: "en-US",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const question = "Which change goes first?";
  const other = "Can I share my copy?";
  const reply = "Please check the title first.";
  const email = "question-" + randomUUID().slice(0, 14) + "@example.com";
  try {
    for (const guest of [first, second]) {
      await guest.goto(url);
      await button(guest, "Ask a question").click();
      await expect(guest.locator(".tf-scene")).toContainText("Second scene");
      const draft = guest.getByRole("textbox", { name: "Question", exact: true });
      if (guest === first) {
        await draft.fill("See пример.рф");
        await expect(guest.getByText("Remove the link before sending.")).toBeVisible();
        await expect(button(guest, "Send question")).toBeDisabled();
        await expect(draft).toHaveValue("See пример.рф");
        await guest.getByLabel("Name (optional)").fill("Elena");
      }
      await draft.fill(guest === first ? question : other);
      await button(guest, "Send question").click();
      await expect(guest.locator(".tf-thread")).toContainText(guest === first ? question : other);
      await expect(guest.locator(".tf-panel")).not.toContainText(guest === first ? other : question);
    }
    await button(first, "Notify me by email").click();
    await first.getByRole("textbox", { name: "Email", exact: true }).fill(email);
    await button(first, "Send code").click();
    const notice = await letter(email, "Enter ");
    const code = notice.match(/Enter (\d{6})/)![1]!;
    const verification = first.getByRole("textbox", { name: "Verification code", exact: true });
    await verification.fill(code === "111111" ? "222222" : "111111");
    await button(first, "Verify email").click();
    await expect(first.getByRole("alert")).toContainText("Incorrect or expired");
    await verification.fill(code);
    await button(first, "Verify email").click();
    await expect(first.locator(".tf-thread")).toContainText("Email verified");
    await confirm(second, "Report");
    const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
    const result = await page.request.post("/api/boards/" + boardId + "/tours", {
      headers: { "X-CSRF-Token": csrfToken },
      data: {
        action: "save",
        requestId: randomUUID(),
        tour: {
          ...tour,
          title: "New order",
          order: [...tour.order].reverse(),
          byId: {
            ...tour.byId,
            [tour.order[1]]: { ...tour.byId[tour.order[1]], caption: "Revised caption" },
          },
        },
      },
    });
    expect(result.status()).toBe(200);
    await button(page, "Back to tours").click();
    await button(page, "Guest questions").click();
    const inbox = page.locator(".tf-panel");
    await expect(inbox).toContainText("Name supplied by guest");
    await expect(inbox).toContainText("Reported");
    await expect(inbox).not.toContainText(email);
    await button(page, question).click();
    await expect(inbox).toContainText("Email verified");
    await button(page, "Open original step").click();
    await expect(page.locator(".rm-tour-player")).toContainText("Second scene");
    await expect(page.locator(".rm-tour-player")).toContainText("Explore the board");
    await expect(page.locator(".rm-tour-player")).not.toContainText("Revised caption");
    await button(page, "Close tour").click();
    await expect(inbox).toContainText("changed since");
    await page.getByRole("textbox", { name: "Reply", exact: true }).fill(reply);
    await button(page, "Send reply").click();
    await expect(inbox).toContainText(reply);
    const notification = await letter(email, "To read the reply");
    for (const secret of [question, other, reply, new URL(url).hash, boardId]) {
      expect(notification).not.toContain(secret);
      expect(notice).not.toContain(secret);
    }
    await button(first, "Refresh questions").click();
    await expect(first.locator(".tf-thread")).toContainText(reply);
    await button(second, "Refresh questions").click();
    await expect(second.locator(".tf-thread")).not.toContainText(reply);
    await button(page, "Back to questions").click();
    await button(page, other).click();
    await confirm(page, "Hide thread");
    await button(second, "Refresh questions").click();
    await expect(second.locator(".tf-panel")).toContainText("no longer available");
    await button(page, "Back to questions").click();
    await button(page, "Back to tours").click();
    await button(page, "Guest links").click();
    await confirm(page, "Revoke link");
    await expect(first.locator(".guest-unavailable")).toBeVisible({ timeout: 12000 });
    await expect(first.locator(".tf-panel")).toHaveCount(0);
    await button(page, "Back to tours").click();
    await button(page, "Guest questions").click();
    await button(page, question).click();
    await expect(inbox).toContainText("Scheduled for deletion");
    await expect(button(page, "Send reply")).toHaveCount(0);
    await confirm(page, "Delete closed release");
    await expect(inbox).toContainText("No guest questions");
  } finally {
    await first.close();
    await second.close();
  }
});
