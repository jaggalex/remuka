import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { enableLink, PASSWORD, register, seedNote, seedObject } from "./helpers";
import { bareCanvas, touch } from "./touch-helpers";

/**
 * The room while its public link is on (ADR-362): the owner, an editor invited by email and
 * a guest who has nothing but the link. An invited person stays a participant. A guest sees
 * no people, cannot call or stop anyone, and still gets the invitation to follow.
 */

interface Screen { width: number; height: number; touch: boolean }
const PC: Screen = { width: 1440, height: 900, touch: false };
const SCREENS: Screen[] = [
  PC,
  { width: 820, height: 1180, touch: true },
  { width: 1180, height: 820, touch: true },
  { width: 712, height: 1138, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 844, height: 390, touch: true },
  { width: 360, height: 640, touch: true },
];

interface Room {
  owner: Page;
  editor: Page;
  boardId: string;
  slug: string;
  newcomer: (name: string, role: "editor" | "viewer") =>
    Promise<{ page: Page; admit: () => Promise<void>; dismiss: () => Promise<void> }>;
  /** Another visitor of the link; `wire` collects every socket frame they receive. */
  guest: (name: string | null) => Promise<{ page: Page; wire: () => string }>;
  close: () => Promise<void>;
}

async function openRoom(browser: Browser, baseURL: string, screen: Screen): Promise<Room> {
  const contexts: BrowserContext[] = [];
  const person = async () => {
    const context = await browser.newContext({
      baseURL, locale: "ru-RU", viewport: { width: screen.width, height: screen.height }, hasTouch: screen.touch,
    });
    contexts.push(context);
    return context.newPage();
  };
  const owner = await person();
  const account = await register(owner, "guest-follow", { user: "Ольга" });
  // Two notes far apart: the room opens at a scale that leaves bare canvas to touch.
  await seedNote(owner, account.boardId, { x: -700, y: -700 }, undefined, "Повестка");
  await seedNote(owner, account.boardId, { x: 700, y: 700 }, undefined, "Итоги");

  /** An account of its own, and the step that turns it into a participant of the room. */
  const newcomer = async (name: string, role: "editor" | "viewer") => {
    const page = await person();
    const email = `e2e-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const registered = await page.request.post("/api/auth/register", { data: { email, password: PASSWORD, name } });
    expect(registered.ok(), await registered.text()).toBeTruthy();
    const { user } = (await registered.json()) as { user: { id: string } };
    const admit = async () => {
      const invited = await owner.request.post(`/api/orgs/${account.orgId}/invitations`, { data: { email } });
      const { url } = (await invited.json()) as { url: string };
      const accepted = await page.request.post("/api/invitations/accept", {
        data: { token: new URL(url).searchParams.get("invite") },
      });
      expect(accepted.ok(), await accepted.text()).toBeTruthy();
      const granted = await owner.request.post(`/api/boards/${account.boardId}/grants`, {
        data: { subjectType: "user", subjectId: user.id, role },
      });
      expect(granted.ok(), await granted.text()).toBeTruthy();
    };
    const dismiss = async () => {
      const removed = await owner.request.delete(`/api/boards/${account.boardId}/grants/user/${user.id}`);
      expect(removed.ok(), await removed.text()).toBeTruthy();
    };
    return { page, admit, dismiss };
  };
  const { page: editor, admit } = await newcomer("Егор", "editor");
  await admit();
  await enableLink(owner, account.boardId);

  await openAs(owner, account.slug);
  await openAs(editor, account.slug);
  return {
    owner, editor, boardId: account.boardId, slug: account.slug, newcomer,
    guest: async (name) => {
      const page = await person();
      const frames: Buffer[] = [];
      page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => frames.push(Buffer.from(payload))));
      await openAs(page, account.slug);
      if (name) {
        await page.getByLabel("Имя").fill(name);
        await page.getByRole("button", { name: "Войти в комнату" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      return { page, wire: () => Buffer.concat(frames).toString("utf8") };
    },
    close: async () => { for (const context of contexts) await context.close(); },
  };
}

async function openAs(page: Page, slug: string): Promise<void> {
  await page.goto(`/r/${slug}?lang=ru`);
  await expect(page.locator(".save-state, .topbar-save").first()).toBeAttached();
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { widgets?: unknown[] } }).__remo;
    return (probe?.widgets?.length ?? 0) > 0;
  }, undefined, { timeout: 20_000 });
}

type Camera = { x: number; y: number; zoom: number };
const cameraOf = (page: Page) =>
  page.evaluate(() => {
    const { x, y, zoom } = (window as unknown as { __remo: { camera: Camera } }).__remo.camera;
    return { x: Math.round(x), y: Math.round(y), zoom: Math.round(zoom * 100) };
  });
const samePlace = async (follower: Page, host: Page) =>
  expect.poll(() => cameraOf(follower)).toEqual(await cameraOf(host));

async function openFollowTab(page: Page) {
  await page.getByRole("button", { name: "Провести", exact: true }).click();
  await page.locator('[data-command="run.follow"]').click();
  return page.locator(".facilitation-panel");
}

async function callEveryone(page: Page): Promise<void> {
  const panel = await openFollowTab(page);
  await panel.getByRole("button", { name: "Позвать всех к себе" }).click();
  await expect(panel).toHaveCount(0);
}

async function stopEveryone(page: Page): Promise<void> {
  const panel = await openFollowTab(page);
  await panel.getByRole("button", { name: "Остановить всех" }).click();
  await panel.getByRole("button", { name: "Закрыть" }).click();
}

const zoomIn = (page: Page) => page.getByRole("button", { name: "Приблизить", exact: true }).click();
const invitation = (page: Page) => page.locator(".follow-invite");
const pill = (page: Page) => page.locator(".follow-pill");

async function expectNoPeople(page: Page): Promise<void> {
  await expect(page.locator(".people-trigger, .peer")).toHaveCount(0);
  const seen = await page.evaluate(() => {
    const probe = (window as unknown as { __remo: { presence: unknown[]; cursors?: () => unknown[] } }).__remo;
    return { presence: probe.presence.length, cursors: probe.cursors?.().length ?? 0 };
  });
  expect(seen).toEqual({ presence: 0, cursors: 0 });
}

for (const screen of SCREENS) {
  const size = `${screen.width}×${screen.height}`;

  test(`an invited editor stays a participant while the link is on, ${size} (UX-130)`, async ({ browser, baseURL }) => {
    const room = await openRoom(browser, baseURL!, screen);
    try {
      const { owner, editor } = room;
      await expect(editor.getByRole("button", { name: "В комнате: 2" })).toBeVisible();
      await editor.reload();
      await expect(editor.getByRole("button", { name: "В комнате: 2" })).toBeVisible();

      await owner.getByRole("button", { name: "Провести", exact: true }).click();
      await owner.getByRole("menuitem", { name: "Огонь" }).click();
      await expect(editor.locator(".reaction-burst")).toHaveText("🔥");

      await editor.getByRole("button", { name: "В комнате: 2" }).click();
      await editor.getByRole("button", { name: "Следовать за Ольга" }).click();
      await expect(pill(editor)).toContainText("Вы следуете за Ольга");
      await zoomIn(owner);
      await samePlace(editor, owner);
    } finally {
      await room.close();
    }
  });

  test(`a guest gets the invitation, follows and sees no people, ${size} (UX-161)`, async ({ browser, baseURL }) => {
    const room = await openRoom(browser, baseURL!, screen);
    try {
      const { owner, editor } = room;
      const { page: guest, wire } = await room.guest("Глеб");
      await expect(owner.getByRole("button", { name: "В комнате: 3" })).toBeVisible();
      await expectNoPeople(guest);

      await zoomIn(owner);
      await callEveryone(owner);
      for (const page of [editor, guest]) {
        await expect(invitation(page)).toContainText("Ольга приглашает всех к своему виду");
        await expect(invitation(page).getByRole("button")).toHaveText(["Следовать", "Остаться"]);
        await expect(invitation(page).getByRole("button", { name: "Следовать" })).toBeInViewport({ ratio: 1 });
      }
      await invitation(editor).getByRole("button", { name: "Остаться" }).click();
      await expect(invitation(editor)).toHaveCount(0);
      await expect(pill(editor)).toHaveCount(0);

      await invitation(guest).getByRole("button", { name: "Следовать" }).click();
      await expect(pill(guest)).toContainText("Вы следуете за Ольга");
      await samePlace(guest, owner);
      await zoomIn(owner);
      await samePlace(guest, owner);
      await expectNoPeople(guest);

      // The guest's own move pauses the mirror; «Продолжить» returns to the host.
      if (screen.touch) {
        const from = await bareCanvas(guest, 120, 60);
        await touch(guest, [{ from, to: { x: from.x - 60, y: from.y + 30 } }]);
      } else {
        await guest.mouse.move(700, 700);
        await guest.mouse.wheel(120, 40);
      }
      await expect(pill(guest)).toContainText("Следование на паузе: Ольга больше не двигает ваш вид");
      const parked = await cameraOf(guest);
      await zoomIn(owner);
      await owner.waitForTimeout(400);
      expect(await cameraOf(guest)).toEqual(parked);
      await pill(guest).getByRole("button", { name: "Продолжить" }).click();
      await samePlace(guest, owner);

      await stopEveryone(owner);
      await expect(pill(guest)).toHaveCount(0);
      await expect(guest.locator(".canvas-notice")).toHaveText("Ольга: следование остановлено.");

      // What reached the guest's browser, not only what it drew.
      expect(wire()).toContain("Ольга");
      expect(wire()).not.toContain("Егор");
      expect(wire()).not.toMatch(/"accountId":"/);
      expect(wire()).not.toMatch(/"handle":"[^"]+"/);
    } finally {
      await room.close();
    }
  });
}

test("a guest has no buttons to call or stop people, and no way around them (UX-166)", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { page: guest } = await room.guest("Глеб");
    const second = await room.guest("Галя");
    const panel = await openFollowTab(guest);
    await expect(panel).toContainText("Когда кто-то из участников позовёт всех к себе, вы увидите приглашение");
    await expect(panel).not.toContainText(/Подписчик|подписчик|Следуйте за участником|пока никто не следует/);
    await expect(panel.locator(".facilitation-body").getByRole("button", { name: /Позвать|Остановить/ })).toHaveCount(0);
    await panel.getByRole("button", { name: "Закрыть" }).click();

    // The search leads to the same tab and offers nothing else.
    await guest.keyboard.press("Control+k");
    await guest.getByRole("combobox").fill("позвать всех");
    await expect(guest.getByRole("option", { name: /Позвать всех к себе|Остановить всех/ })).toHaveCount(0);
    await guest.keyboard.press("Escape");

    await callEveryone(room.owner);
    await expect(invitation(guest)).toBeVisible();
    await expect(invitation(second.page)).toBeVisible();
    expect(second.wire()).not.toContain("Глеб");
  } finally {
    await room.close();
  }
});

test("the invitation waits behind the name window and survives an answer given late", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { page: guest } = await room.guest(null);
    await expect(guest.getByRole("dialog")).toBeVisible();
    await callEveryone(room.owner);
    await expect(invitation(guest)).toBeAttached();
    await guest.getByLabel("Имя").fill("Глеб");
    await guest.keyboard.press("Enter");
    await expect(guest.getByRole("dialog")).toHaveCount(0);
    await invitation(guest).getByRole("button", { name: "Следовать" }).press("Enter");
    await expect(pill(guest)).toContainText("Вы следуете за Ольга");
    await zoomIn(room.owner);
    await samePlace(guest, room.owner);
  } finally {
    await room.close();
  }
});

test("a guest keeps a host who reloads, is told when they leave, and follows the next one", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { owner, editor } = room;
    const { page: guest } = await room.guest("Глеб");
    await callEveryone(owner);
    await invitation(guest).getByRole("button", { name: "Следовать" }).click();
    await openAs(owner, room.slug);
    await zoomIn(owner);
    await samePlace(guest, owner);
    await expect(pill(guest)).toBeVisible();

    await callEveryone(editor);
    await expect(invitation(guest)).toContainText("Егор приглашает всех к своему виду");
    await invitation(guest).getByRole("button", { name: "Следовать" }).click();
    await expect(pill(guest)).toContainText("Вы следуете за Егор");
    await zoomIn(editor);
    await samePlace(guest, editor);

    await editor.close();
    await expect(guest.locator(".canvas-notice")).toHaveText("Егор больше не в комнате. Следование закончилось.");
    await expect(pill(guest)).toHaveCount(0);
  } finally {
    await room.close();
  }
});

test("an old stop does not end a follow that starts after it (UX-168)", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { owner, editor } = room;
    const { page: guest } = await room.guest("Глеб");
    const accept = (page: Page) => invitation(page).getByRole("button", { name: "Следовать" }).click();

    // The guest follows and is let go; the editor has only seen the invitation.
    await callEveryone(owner);
    await accept(guest);
    await expect(pill(guest)).toBeVisible();
    await invitation(editor).getByRole("button", { name: "Остаться" }).click();
    await stopEveryone(owner);
    await expect(pill(guest)).toHaveCount(0);

    // By hand: the first attempt works, and a new stop still ends it.
    await editor.getByRole("button", { name: "В комнате: 3" }).click();
    await editor.getByRole("button", { name: "Следовать за Ольга" }).click();
    await zoomIn(owner);
    await samePlace(editor, owner);
    await expect(pill(editor)).toContainText("Вы следуете за Ольга");
    await stopEveryone(owner);
    await expect(pill(editor)).toHaveCount(0);

    // By a new invitation, in a tab that has never followed anybody.
    await openAs(editor, room.slug);
    await callEveryone(owner);
    await accept(editor);
    await zoomIn(owner);
    await samePlace(editor, owner);
    await expect(pill(editor)).toContainText("Вы следуете за Ольга");

    // The host lets everyone go: an unanswered card leaves a participant, and a guest who
    // answers it is told that it is over.
    const late = await editor.context().newPage();
    await openAs(late, room.slug);
    await expect(invitation(late)).toBeVisible();
    await expect(invitation(guest)).toBeVisible();
    await stopEveryone(owner);
    await expect(pill(editor)).toHaveCount(0);
    await expect(invitation(late)).toHaveCount(0);
    await accept(guest);
    await expect(guest.locator(".canvas-notice")).toHaveText("Ольга: следование остановлено.");
    await expect(pill(guest)).toHaveCount(0);
  } finally {
    await room.close();
  }
});

test("a following guest is taken along by a show, and still sees no people", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { owner } = room;
    await seedObject(owner, room.boardId, { type: "frame", x: 3000, y: 2000, width: 800, height: 500, title: "Слайд" });
    const { page: guest } = await room.guest("Глеб");
    await callEveryone(owner);
    await invitation(guest).getByRole("button", { name: "Следовать" }).click();
    await owner.getByRole("button", { name: "Провести", exact: true }).click();
    await owner.locator('[data-command="run.presentation"]').click();
    await expect.poll(async () => (await cameraOf(owner)).x).toBe(3000);
    await samePlace(guest, owner);
    await expect(pill(guest)).toBeVisible();
    await expectNoPeople(guest);
  } finally {
    await room.close();
  }
});

test("turning the link off closes the room to a following guest", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { page: guest } = await room.guest("Глеб");
    await callEveryone(room.owner);
    await invitation(guest).getByRole("button", { name: "Следовать" }).click();
    await expect(pill(guest)).toBeVisible();
    const off = await room.owner.request.put(`/api/boards/${room.boardId}/link`, { data: { enabled: false } });
    expect(off.ok()).toBeTruthy();
    await expect(guest.getByRole("heading", { name: "Ссылка неактивна" })).toBeVisible();
    await expect(pill(guest)).toHaveCount(0);
  } finally {
    await room.close();
  }
});

test("a guest reads the results of an open vote without the names (ADR-363)", async ({ browser, baseURL }) => {
  const room = await openRoom(browser, baseURL!, PC);
  try {
    const { page: guest } = await room.guest("Гость");
    const objectId = await room.owner.evaluate(() =>
      (window as unknown as { __remo: { widgets: { id: string }[] } }).__remo.widgets[0]!.id);
    const started = await room.owner.request.post(`/api/boards/${room.boardId}/vote-sessions`, {
      data: { objectIds: [objectId], votesPerSubject: 1, minutes: 10, anonymous: false },
    });
    expect(started.status()).toBe(201);
    const { session } = (await started.json()) as { session: { id: string } };
    for (const voter of [room.editor, guest]) {
      const cast = await voter.request.post(`/api/vote-sessions/${session.id}/votes`, { data: { objectId } });
      expect(cast.ok(), await cast.text()).toBeTruthy();
    }
    // The guest was in the room when the vote ended: the news arrives as it does for everybody.
    await expect(guest.locator(".vote-board-bar")).toBeVisible();
    await room.owner.request.post(`/api/vote-sessions/${session.id}/end`);

    const results = async (page: Page) => {
      await expect(page.locator(".vote-board-bar")).toContainText("завершено", { ignoreCase: true });
      await page.locator(".vote-board-bar").click();
      const panel = page.locator(".vote-results");
      await expect(panel).toContainText("Повестка");
      return panel;
    };
    const seen = await results(guest);
    await expect(seen.locator(".vote-count").first()).toHaveText("2");
    await expect(seen.locator(".vote-row-toggle, .vote-summary")).toHaveCount(0);
    await expect(seen).not.toContainText("Егор");
    // An invited person still sees who voted while the link is on.
    await expect((await results(room.editor)).locator(".vote-summary")).toContainText("Егор");

    // The names follow the access of an open tab, in both directions.
    const { page: vera, admit, dismiss } = await room.newcomer("Вера", "viewer");
    await openAs(vera, room.slug);
    const open = await results(vera);
    await expect(open).not.toContainText("Егор");
    await admit();
    await expect(open.locator(".vote-summary")).toContainText("Егор");
    await dismiss();
    await expect(open.locator(".vote-count").first()).toHaveText("2");
    await expect(open).not.toContainText("Егор");
  } finally {
    await room.close();
  }
});
