import { test, expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { addComment, addSticky, enableLink, freshBoard, openBoard, openComments, PASSWORD, register, seedObject, setAccountLanguage, type Account } from "./helpers";

test("a comment thread survives a reload, has a pin, and resolve hides it", async ({ page }) => {
  await freshBoard(page, "comments");
  await openComments(page);
  await expect(page.locator(".comments-panel")).toBeVisible();
  await addComment(page, "First comment");
  // The thread is anchored to the centre of the view, so a pin marks that place.
  await expect(page.locator(".comment-pin")).toHaveCount(1);

  const reply = page.locator(".comment-reply textarea");
  await reply.fill("A reply");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comments-thread")).toContainText("A reply");

  await page.getByRole("button", { name: "Resolve" }).click();
  await expect(page.locator(".comments-list li")).toHaveCount(0);
  await expect(page.locator(".comment-pin")).toHaveCount(0);
  // T8: resolved threads are a tab, not a reveal switch.
  await page.getByRole("tab", { name: "Resolved · 1" }).click();
  await expect(page.locator(".comments-list li")).toHaveCount(1);
  await expect(page.locator(".comment-pin")).toHaveCount(1);

  await page.reload();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  // The resolved thread is still there, just on its own tab — pin included.
  await openComments(page);
  await page.getByRole("tab", { name: "Resolved · 1" }).click();
  await expect(page.locator(".comment-pin")).toHaveCount(1);
  await page.locator(".comment-pin").click();
  await expect(page.locator(".comments-thread")).toContainText("A reply");
});

test("a comment on one tab reaches another tab through the socket nudge", async ({ page }) => {
  const account: Account = await freshBoard(page, "comments-live");
  const second = await page.context().newPage();
  await openBoard(second, account.slug);

  await openComments(page);
  await addComment(page, "Live comment");

  // No reload and no polling: the empty frame of type 11 makes the other tab reload.
  await expect(second.locator(".comment-pin")).toHaveCount(1, { timeout: 10_000 });
  await second.close();
});

test("a commenter on another account sees the pin and replies live", async ({ page, browser }) => {
  const account = await freshBoard(page, "comments-account");
  const origin = new URL(page.url()).origin;
  await openComments(page);
  await addComment(page, "From the owner");

  // A real second account, not a second tab: `commenter` holds board.comment only.
  const second = await browser.newContext({ baseURL: origin, locale: "en-US" });
  const email = `e2e-commenter-${Date.now()}@example.com`;
  const registered = await second.request.post("/api/auth/register", {
    data: { email, password: "e2e-password-123", name: "Commenter" },
  });
  const commenter = (await registered.json()) as { user: { id: string } };
  const invite = await page.request.post(`/api/orgs/${account.orgId}/invitations`, {
    data: { email },
  });
  const invited = (await invite.json()) as { url: string };
  await second.request.post("/api/invitations/accept", {
    data: { token: new URL(invited.url).searchParams.get("invite") },
  });
  await page.request.post(`/api/boards/${account.boardId}/grants`, {
    data: { subjectType: "user", subjectId: commenter.user.id, role: "commenter" },
  });

  const commenterPage = await second.newPage();
  await openBoard(commenterPage, account.slug, { user: "Commenter" });
  await expect(commenterPage.locator(".comment-pin")).toHaveCount(1, { timeout: 10_000 });

  await expect(commenterPage.locator(".topbar-save .rm-readonly")).toHaveText("Can comment");
  await commenterPage.locator(".comment-pin").click();
  await expect(commenterPage.locator(".comments-thread")).toContainText("From the owner");
  await commenterPage.locator(".comment-reply textarea").fill("From the commenter");
  await commenterPage.getByRole("button", { name: "Send" }).click();
  await expect(commenterPage.locator(".comments-thread")).toContainText("From the commenter");

  // The owner's open thread receives the reply without a reload or a poll.
  await expect(page.locator(".comments-thread")).toContainText("From the commenter", {
    timeout: 10_000,
  });
  await second.close();
});

/** World point → client point for the only note on an empty board. */
async function noteClientPoint(page: Page) {
  return page.evaluate(() => {
    const probe = window as unknown as {
      __remo: {
        widgets: Array<{ type: string; x: number; y: number }>;
        camera: { x: number; y: number; zoom: number };
      };
    };
    const note = probe.__remo.widgets.find((widget) => widget.type === "sticky_note");
    if (!note) throw new Error("no note on the board");
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (note.x - probe.__remo.camera.x) * probe.__remo.camera.zoom,
      y: rect.top + rect.height / 2 + (note.y - probe.__remo.camera.y) * probe.__remo.camera.zoom,
    };
  });
}

test("a comment pin is under an open object panel and never takes its click", async ({ page }) => {
  await freshBoard(page, "comments-layers", { template: "empty" });
  await addSticky(page);

  const bar = page.getByRole("toolbar", { name: "Object properties" });
  await expect(bar).toBeVisible();
  const firstBar = (await bar.boundingBox())!;
  // Deselect: the bar goes away, so a comment can be placed exactly where the bar will
  // return. The placement layer is the social layer, below every panel (ADR-139).
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);

  await openComments(page);
  await page.getByRole("button", { name: "New comment" }).click();
  // Anchored near the bottom of the bar's box: the pin's 28 px body then sits inside the
  // box the bar will occupy once the note is selected again.
  const anchor = { x: firstBar.x + firstBar.width / 2, y: firstBar.y + firstBar.height - 8 };
  await page.mouse.click(anchor.x, anchor.y);
  const composer = page.locator(".comment-composer textarea");
  await expect(composer).toBeVisible();
  await composer.fill("Pin under the panel");
  await page.locator(".comment-composer").getByRole("button", { name: "Create" }).click();
  const pin = page.locator(".comment-pin");
  await expect(pin).toHaveCount(1);

  // Select the note again: the bar returns over the pin's anchor.
  const note = await noteClientPoint(page);
  await page.mouse.click(note.x, note.y);
  await expect(bar).toBeVisible();

  // The higher layer owns the pixel: over the panel the hit target is the panel.
  const barBox = (await bar.boundingBox())!;
  const hit = await page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return {
        pin: Boolean(element?.closest(".comment-pin")),
        panel: Boolean(element?.closest(".sticky-bar")),
      };
    },
    { x: barBox.x + barBox.width / 2, y: barBox.y + barBox.height / 2 },
  );
  expect(hit.panel).toBe(true);
  expect(hit.pin).toBe(false);

  // The layer ladder itself, not only this one overlap: social < panels.
  const layers = await page.evaluate(() => {
    const z = (selector: string) =>
      Number(getComputedStyle(document.querySelector(selector)!).zIndex);
    return { pins: z(".comment-pins"), panel: z(".sticky-bar") };
  });
  expect(layers.pins).toBeLessThan(layers.panel);
});

/** Another account in the room with one role, in a browser of its own. */
async function member(
  owner: Page, account: Account, browser: Browser, role: "viewer" | "commenter", options: BrowserContextOptions = {},
) {
  const context = await browser.newContext({ baseURL: new URL(owner.url()).origin, ...options });
  const page = await context.newPage();
  const { email } = await register(page, role);
  const invited = await owner.request.post(`/api/orgs/${account.orgId}/invitations`, { data: { email } });
  const token = new URL((await invited.json()).url).searchParams.get("invite");
  expect((await page.request.post("/api/invitations/accept", { data: { token } })).ok()).toBe(true);
  const { user } = await (await page.request.get("/api/auth/me")).json();
  const granted = await owner.request.post(`/api/boards/${account.boardId}/grants`, {
    data: { subjectType: "user", subjectId: user.id, role },
  });
  expect(granted.ok(), await granted.text()).toBe(true);
  return page;
}

test("a discussion says what it is about, is new only to others, and is reopened for everyone (UX-114, UX-115, UX-116)", async ({ page, browser }) => {
  const account = await freshBoard(page, "threads", { template: "empty" });
  const make = (type: string, y: number, words: object) =>
    seedObject(page, account.boardId, { type, x: 0, y, width: 160, height: 100, ...words });
  const objects = [
    await make("sticky_note", -240, { content: "Идея" }),
    await make("frame", -80, { title: "План" }),
    await make("shape", 80, {}),
    "deleted-object",
  ];
  const collection = `/api/boards/${account.boardId}/comments`;
  for (const anchor of [...objects.map((widgetId) => ({ kind: "widget", widgetId })), { kind: "point", x: 260, y: 0 }]) {
    const made = await page.request.post(collection, { data: { anchor, body: "Вопрос" } });
    expect(made.ok(), await made.text()).toBe(true);
  }

  // The author, here and signed in on another device: nothing new.
  await setAccountLanguage(page, "ru");
  const { email } = account;
  const device = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage();
  expect((await device.request.post("/api/auth/login", { data: { email, password: PASSWORD } })).ok()).toBe(true);
  for (const own of [page, device]) {
    await openBoard(own, account.slug, { lang: "ru" });
    await expect(own.locator(".comment-pin")).toHaveCount(4);
    await expect(own.locator(".comment-pin.unread")).toHaveCount(0);
    await expect(own.locator(".topbar").getByText("новых")).toHaveCount(0);
  }
  await device.context().close();
  await openComments(page);

  const commenter = await member(page, account, browser, "commenter");
  await openBoard(commenter, account.slug, { lang: "ru" });
  await expect(commenter.locator(".comment-pin.unread")).toHaveCount(4);
  await openComments(commenter);
  expect((await commenter.locator(".comments-about").allTextContents()).sort()).toEqual([
    "к стикеру «Идея»", "к точке на холсте", "к удалённому объекту", "к фигуре", "к фрейму «План»",
  ]);

  // A request that fails leaves the thread and the focus where they were.
  const failing = async (name: string) => {
    await commenter.route("**/comments/*", (route) => route.request().method() === "PATCH" ? route.abort() : route.continue());
    const button = point(commenter).getByRole("button", { name });
    await button.focus();
    await commenter.keyboard.press("Enter");
    await expect(commenter.locator(".comments-panel .auth-error")).toBeVisible();
    await expect(button).toBeFocused();
    await commenter.unroute("**/comments/*");
  };

  // Resolved by mistake: the way back is on the tab where the thread is, from the keyboard too.
  const point = (who: Page) => who.locator(".comments-thread", { hasText: "к точке на холсте" });
  await failing("Решить");
  await point(commenter).getByRole("button", { name: "Решить" }).click();
  await expect(point(commenter)).toHaveCount(0);
  await expect(point(page)).toHaveCount(0);
  const tab = commenter.getByRole("tab", { name: /^Решённые/ });
  await tab.click();
  await failing("Переоткрыть");
  await commenter.keyboard.press("Enter");
  await expect(point(commenter)).toHaveCount(0);
  await expect(tab).toBeFocused();
  await expect(point(page)).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "Открытые · 5" })).toBeVisible();
  await commenter.context().close();
});

const onRail = (page: Page) => page.locator(".tool-rail").getByRole("button", { name: "Ещё", exact: true });

test("a commenter finds the comment under «More», a viewer and a guest find nothing (UX-117)", async ({ page, browser }) => {
  const account = await freshBoard(page, "more-role", { template: "empty" });
  const commenter = await member(page, account, browser, "commenter", { viewport: { width: 1366, height: 768 } });
  const finger = await member(page, account, browser, "commenter", {
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  });
  const list = (who: Page) => who.getByRole("menu", { name: "Ещё", exact: true });

  await openBoard(commenter, account.slug, { lang: "ru" });
  await onRail(commenter).click();
  await expect(list(commenter).locator("button:enabled")).toHaveText(["Комментарий"]);
  // From the keyboard: Escape gives the focus back, Tab reaches the only row that works.
  await commenter.keyboard.press("Tab");
  await commenter.keyboard.press("Escape");
  await expect(list(commenter)).toHaveCount(0);
  await expect(onRail(commenter)).toBeFocused();
  await commenter.keyboard.press("Enter");
  await list(commenter).getByRole("menuitem", { name: "Комментарий" }).focus();
  await commenter.keyboard.press("Enter");

  await openBoard(finger, account.slug, { lang: "ru" });
  await onRail(finger).tap();
  await list(finger).getByRole("menuitem", { name: "Комментарий" }).tap();
  for (const who of [commenter, finger]) {
    await expect(who.locator(".comment-placement")).toBeVisible();
    const box = (await who.locator(".comment-placement").boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + 160 };
    if (who === finger) await who.touchscreen.tap(at.x, at.y);
    else await who.mouse.click(at.x, at.y);
    await expect(who.getByRole("dialog", { name: "Новый комментарий" })).toContainText("Комментарий к точке на холсте");
    await who.locator(".comment-composer textarea").fill("Из рельса");
    await who.locator(".comment-composer").getByRole("button", { name: "Создать" }).click();
    await expect(who.locator(".comment-composer")).toHaveCount(0);
  }
  await expect(page.locator(".comment-pin")).toHaveCount(2);

  const viewer = await member(page, account, browser, "viewer");
  await enableLink(page, account.boardId);
  const guest = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage();
  for (const who of [viewer, guest]) {
    await who.goto(`/r/${account.slug}?lang=ru`);
    await expect(who.locator(".tool-rail")).toBeVisible();
    await expect(who.locator(".topbar-save .rm-readonly")).toBeVisible();
    await expect(onRail(who)).toBeDisabled();
  }
  for (const who of [commenter, finger, viewer, guest]) await who.context().close();
});
