import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { enableLink, PASSWORD, register, seedNote } from "./helpers";
import type { TourStep } from "../apps/web/src/tourTypes";

/**
 * What an open tab knows about its room (ADR-380): a person stays in the list of people while
 * their access changes, an invitation can be answered over a tour, and a room that loads
 * slowly is fitted once, when all of it is here.
 */

interface Box { id: string; x: number; y: number; width: number; height: number }
interface Probe {
  __remo?: { widgets: Box[]; camera: { x: number; y: number; zoom: number }; selectedIds: string[] };
}

const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** Every context a scenario opens, closed at its end whatever happens. */
const opened: BrowserContext[] = [];
test.afterEach(async () => {
  for (const context of opened.splice(0)) await context.close();
});

async function person(browser: Browser, baseURL: string, viewport = PC): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: "ru-RU", viewport, hasTouch: viewport === PHONE });
  opened.push(context);
  return context.newPage();
}

async function newcomer(page: Page, name: string): Promise<{ id: string; email: string }> {
  const email = `e2e-${randomUUID()}@example.com`;
  const registered = await page.request.post("/api/auth/register", { data: { email, password: PASSWORD, name } });
  expect(registered.ok(), await registered.text()).toBeTruthy();
  return { id: ((await registered.json()) as { user: { id: string } }).user.id, email };
}

async function joinSpace(owner: Page, orgId: string, page: Page, email: string): Promise<void> {
  const invited = await owner.request.post(`/api/orgs/${orgId}/invitations`, { data: { email } });
  const { url } = (await invited.json()) as { url: string };
  const accepted = await page.request.post("/api/invitations/accept", {
    data: { token: new URL(url).searchParams.get("invite") },
  });
  expect(accepted.ok(), await accepted.text()).toBeTruthy();
}

async function grant(owner: Page, boardId: string, subjectId: string, role: string | null): Promise<void> {
  const grants = `/api/boards/${boardId}/grants`;
  const response = role
    ? await owner.request.post(grants, { data: { subjectType: "user", subjectId, role } })
    : await owner.request.delete(`${grants}/user/${subjectId}`);
  expect(response.ok(), await response.text()).toBeTruthy();
}

const enter = (page: Page, slug: string, query = "") => page.goto(`/r/${slug}?lang=ru${query}`);
const saved = (page: Page) =>
  expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
const people = (page: Page, count: number) => page.getByRole("button", { name: `В комнате: ${count}`, exact: true });
const isRoomSocket = (url: URL) => !url.search.includes("token=") && url.pathname !== "/";

/** The network between this page and its room: slow, silent about the content, or gone. */
async function network(page: Page) {
  const state = { delay: 0, loading: false, down: false };
  const held: Array<() => void> = [];
  const live = new Set<() => Promise<void>>();
  await page.routeWebSocket(isRoomSocket, (socket) => {
    if (state.down) {
      void socket.close({ code: 1011, reason: "down" });
      return;
    }
    const server = socket.connectToServer();
    live.add(async () => {
      await server.close();
      await socket.close({ code: 1011, reason: "drop" });
    });
    const later = (send: (message: string | Buffer) => void) => (message: string | Buffer) => {
      if (state.delay) setTimeout(() => send(message), state.delay);
      else send(message);
    };
    socket.onMessage(later((message) => server.send(message)));
    server.onMessage(later((message) => {
      // Sync step 2 is the content of the room; the edits of others come as updates.
      const content = typeof message !== "string" && message[0] === 0 && message[1] === 1;
      if (state.loading && content) held.push(() => socket.send(message));
      else socket.send(message);
    }));
  });
  return {
    state,
    drop: async () => {
      const closing = [...live];
      live.clear();
      for (const close of closing) await close();
    },
    loaded: () => {
      state.loading = false;
      for (const send of held.splice(0)) send();
    },
  };
}

for (const delay of [0, 400]) {
  test(`a person stays in the room while their access changes, network ${delay} ms (UX-169)`, async ({ browser, baseURL }) => {
    const owner = await person(browser, baseURL!);
    const room = await register(owner, "room-state", { user: "Ольга" });
    await seedNote(owner, room.boardId, { x: 0, y: 0 }, undefined, "Повестка");
    await enableLink(owner, room.boardId);
    await enter(owner, room.slug);
    await saved(owner);

    const vera = await person(browser, baseURL!);
    const account = await newcomer(vera, "Вера");
    await joinSpace(owner, room.orgId, vera, account.email);
    (await network(vera)).state.delay = delay;
    await enter(vera, room.slug);
    await saved(vera);
    // A tab that has been in the room for a while: its presence has counted many moves.
    for (let step = 0; step < 30; step += 1) await vera.mouse.move(400 + step * 8, 400);
    await expect(people(owner, 2)).toBeVisible();
    await expect(people(vera, 2)).toHaveCount(0);

    // From here on nobody touches Vera's mouse. By the link, invited, and back.
    for (const role of ["viewer", "commenter", null, "viewer", "editor", "viewer", "commenter"]) {
      const reconnected = vera.waitForEvent("websocket", { predicate: (socket) => isRoomSocket(new URL(socket.url())) });
      await grant(owner, room.boardId, account.id, role);
      await reconnected;
      await expect(people(owner, 2), `after ${role ?? "the link alone"}`).toBeVisible();
      // A guest of the link sees no people; everyone else sees both.
      await expect(people(vera, 2)).toHaveCount(role ? 1 : 0);
      await expect(people(owner, 2)).toBeVisible();
    }

    // Two tabs of one person are two entries, and both go through a change.
    const second = await vera.context().newPage();
    await enter(second, room.slug);
    await saved(second);
    await expect(people(owner, 3)).toBeVisible();
    await grant(owner, room.boardId, account.id, "viewer");
    await expect(people(vera, 3)).toBeVisible();
    await expect(people(second, 3)).toBeVisible();
    await expect(people(owner, 3)).toBeVisible();
    await second.close();
    await expect(people(owner, 2)).toBeVisible();

    // Withdrawn access takes the person away, and they do not come back by themselves.
    const unlinked = await owner.request.put(`/api/boards/${room.boardId}/link`, { data: { enabled: false } });
    expect(unlinked.ok(), await unlinked.text()).toBeTruthy();
    await expect(people(vera, 2)).toBeVisible();
    await grant(owner, room.boardId, account.id, null);
    await expect(people(owner, 2)).toHaveCount(0);
    await owner.waitForTimeout(1500);
    await expect(people(owner, 2)).toHaveCount(0);
  });
}

test("a person comes back as soon as the network does, and only with access (UX-169)", async ({ browser, baseURL }) => {
  const owner = await person(browser, baseURL!);
  const room = await register(owner, "room-drop", { user: "Ольга" });
  await seedNote(owner, room.boardId, { x: 0, y: 0 }, undefined, "Повестка");
  await enter(owner, room.slug);
  await saved(owner);
  const vera = await person(browser, baseURL!);
  const account = await newcomer(vera, "Вера");
  await joinSpace(owner, room.orgId, vera, account.email);
  await grant(owner, room.boardId, account.id, "viewer");
  const net = await network(vera);
  await enter(vera, room.slug);
  await saved(vera);
  await people(owner, 2).click();
  await owner.getByRole("button", { name: "Следовать за Вера" }).click();
  await owner.keyboard.press("Escape");
  const pill = owner.locator(".follow-pill");
  await expect(pill).toContainText("Вы следуете за Вера");
  const second = await vera.context().newPage();
  await enter(second, room.slug);
  await saved(second);
  await expect(people(owner, 3)).toBeVisible();

  // Nobody touches the mouse. The other tab of the same person stays all the time.
  const drop = async () => {
    net.state.down = true;
    await net.drop();
    await expect(people(owner, 2)).toBeVisible();
    await owner.waitForTimeout(600);
  };
  for (let round = 0; round < 3; round += 1) {
    await drop();
    const reconnected = vera.waitForEvent("websocket", { predicate: (socket) => isRoomSocket(new URL(socket.url())) });
    net.state.down = false;
    await reconnected;
    await expect(people(owner, 3), `drop ${round + 1}`).toBeVisible({ timeout: 4000 });
    await expect(pill).toContainText("Вы следуете за Вера");
  }

  // Access withdrawn while the tab is away: the network returns, the person does not.
  await drop();
  await grant(owner, room.boardId, account.id, null);
  net.state.down = false;
  await expect(people(owner, 2)).toHaveCount(0);
  await owner.waitForTimeout(4000);
  await expect(owner.getByRole("button", { name: /^В комнате: [23]$/ })).toHaveCount(0);
});

async function writeTour(owner: Page, boardId: string): Promise<string> {
  const steps = [0, 1].map((index): TourStep => ({
    stepId: randomUUID(), title: `Сцена ${index + 1}`, caption: "Посмотрите сюда", seconds: 30,
    target: { kind: "rect", x: index * 300, y: 0, w: 600, h: 420 },
  }));
  const tourId = randomUUID();
  const { csrfToken } = (await (await owner.request.get("/api/auth/me")).json()) as { csrfToken: string };
  const written = await owner.request.post(`/api/boards/${boardId}/tours`, {
    headers: { "X-CSRF-Token": csrfToken },
    data: { action: "save", requestId: randomUUID(), tour: {
      schema: 1, tourId, title: "Знакомство", goal: "", revision: null, locale: "ru",
      order: steps.map((step) => step.stepId), byId: Object.fromEntries(steps.map((step) => [step.stepId, step])),
    } },
  });
  expect(written.ok(), await written.text()).toBeTruthy();
  return tourId;
}

for (const [size, viewport] of Object.entries({ desktop: PC, phone: PHONE })) {
  test(`the invitation is answered over a tour opened by a link, ${size} (UX-170)`, async ({ browser, baseURL }) => {
    const owner = await person(browser, baseURL!);
    const room = await register(owner, "room-tour", { user: "Ольга" });
    await seedNote(owner, room.boardId, { x: -700, y: -700 }, undefined, "Повестка");
    await seedNote(owner, room.boardId, { x: 700, y: 700 }, undefined, "Итоги");
    const tourId = await writeTour(owner, room.boardId);

    const vera = await person(browser, baseURL!, viewport);
    const account = await newcomer(vera, "Вера");
    await joinSpace(owner, room.orgId, vera, account.email);
    await grant(owner, room.boardId, account.id, "viewer");
    await enter(owner, room.slug);
    await saved(owner);
    await enter(vera, room.slug, `&tour=${tourId}`);
    const player = vera.locator(".rm-tour-player");
    await expect(player).toHaveAttribute("data-state", "playing");

    const call = async () => {
      await owner.getByRole("button", { name: "Провести", exact: true }).click();
      await owner.locator('[data-command="run.follow"]').click();
      await owner.getByRole("button", { name: "Позвать всех к себе" }).click();
    };
    const invitation = vera.locator(".follow-invite");
    const answer = (name: string) => invitation.getByRole("button", { name, exact: true });
    const press = (name: string) => (viewport === PHONE ? answer(name).tap() : answer(name).click());

    // To stay is to go on with the tour: it neither stops nor closes.
    await call();
    await expect(invitation).toHaveCount(1);
    for (const name of ["Следовать", "Остаться"]) await expect(answer(name)).toBeInViewport({ ratio: 1 });
    await press("Остаться");
    await expect(invitation).toHaveCount(0);
    await expect(player).toHaveAttribute("data-state", "playing");

    // To follow is to leave the tour: one person's view cannot obey both.
    await call();
    if (viewport === PHONE) await press("Следовать");
    else {
      // The invitation takes no focus; Tab reaches it, and Space presses it, not the tour.
      await expect(invitation).toBeVisible();
      for (let step = 0; step < 12 && !(await answer("Следовать").evaluate((node) => node === document.activeElement)); step += 1) {
        await vera.keyboard.press("Tab");
      }
      await expect(answer("Следовать")).toBeFocused();
      await vera.keyboard.press("Space");
    }
    await expect(player).toHaveCount(0);
    await expect(invitation).toHaveCount(0);
    await expect(vera.locator(".follow-pill")).toContainText("Вы следуете за Ольга");
    await owner.getByRole("button", { name: "Приблизить", exact: true }).click();
    const view = (page: Page) => page.evaluate(() => {
      const { x, y, zoom } = (window as unknown as Probe).__remo!.camera;
      return [x, y, zoom * 100].map(Math.round);
    });
    await expect.poll(async () => JSON.stringify(await view(vera)) === JSON.stringify(await view(owner))).toBe(true);
  });
}

/** How many objects there are, how many are fully in sight, and the zoom. */
const sight = (page: Page) => page.evaluate(() => {
  const probe = (window as unknown as Probe).__remo;
  if (!probe) return { all: 0, seen: 0, zoom: 0 };
  const { widgets, camera } = probe;
  const canvas = document.querySelector(".layer.overlay")!.getBoundingClientRect();
  const inside = (centre: number, half: number, middle: number, size: number) =>
    Math.abs(centre - middle) + half <= size / 2 / camera.zoom;
  return {
    all: widgets.length,
    seen: widgets.filter((box) => inside(box.x, box.width / 2, camera.x, canvas.width) &&
      inside(box.y, box.height / 2, camera.y, canvas.height)).length,
    zoom: Math.round(camera.zoom * 100),
  };
});

const FAR = [[-2200, -1200], [2200, -1200], [0, 0], [-2200, 1200], [2200, 1200]] as const;

async function wideRoom(browser: Browser, baseURL: string, notes: ReadonlyArray<readonly [number, number]> = FAR) {
  const owner = await person(browser, baseURL);
  const room = await register(owner, "room-load", { user: "Ольга" });
  for (const [x, y] of notes) await seedNote(owner, room.boardId, { x, y }, undefined, "Заметка");
  return { owner, room, net: await network(owner) };
}

async function write(page: Page, text: string): Promise<void> {
  await page.getByRole("button", { name: "Стикер", exact: true }).click();
  await page.locator(".inline-editor").fill(text);
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);
}

test("an edit made while the room loads does not take the view from the room (UX-174)", async ({ browser, baseURL }) => {
  const { owner, room, net } = await wideRoom(browser, baseURL!);
  net.state.loading = true;
  // Somebody keeps the room open, so its content comes only as the answer to a request.
  const other = await owner.context().newPage();
  await enter(other, room.slug);
  await saved(other);
  await enter(owner, room.slug);
  await expect(people(other, 2)).toBeVisible();

  // Somebody else edits first, then the person does.
  await seedNote(owner, room.boardId, { x: 300, y: 300 }, undefined, "Сосед");
  await expect.poll(async () => (await sight(owner)).all).toBe(1);
  expect((await sight(owner)).zoom).toBe(40);
  // The person is still typing when the room arrives.
  await owner.getByRole("button", { name: "Стикер", exact: true }).click();
  const editor = owner.locator(".inline-editor");
  await editor.fill("Ранняя");
  await expect.poll(async () => (await sight(owner)).all).toBe(2);
  expect((await sight(owner)).zoom).toBe(40);

  net.loaded();
  await saved(owner);
  await expect.poll(async () => (await sight(owner)).all).toBe(7);
  await owner.keyboard.type(" правка");
  await expect(editor).toHaveText("Ранняя правка");
  await owner.keyboard.press("Escape");
  await expect.poll(() => sight(owner)).toMatchObject({ all: 7, seen: 7 });
  // Once: an object added afterwards moves nothing.
  const fitted = await sight(owner);
  await seedNote(owner, room.boardId, { x: 6000, y: 0 }, undefined, "Далеко");
  await expect.poll(() => sight(owner)).toEqual({ all: 8, seen: 7, zoom: fitted.zoom });
});

test("the first note of an empty room that loads slowly stays where it was written (UX-174)", async ({ browser, baseURL }) => {
  const { owner, room, net } = await wideRoom(browser, baseURL!, []);
  net.state.loading = true;
  await enter(owner, room.slug);
  await write(owner, "Первая");
  net.loaded();
  await saved(owner);
  await owner.waitForTimeout(300);
  expect(await sight(owner)).toEqual({ all: 1, seen: 1, zoom: 40 });
});

for (const moved of [false, true]) {
  test(`a room opened without its server is fitted when it arrives${moved ? ", unless the view was chosen" : ""} (UX-174)`, async ({ browser, baseURL }) => {
    const { owner, room, net } = await wideRoom(browser, baseURL!);
    net.state.down = true;
    await enter(owner, room.slug);
    await expect(owner.locator(".save-state")).toHaveAttribute("data-state", "offline");
    await write(owner, "Без сети");
    await expect.poll(async () => (await sight(owner)).all).toBe(1);
    expect((await sight(owner)).zoom).toBe(40);
    if (moved) await owner.getByRole("button", { name: "Приблизить", exact: true }).click();
    const before = await sight(owner);

    net.state.down = false;
    await saved(owner);
    await expect.poll(async () => (await sight(owner)).all).toBe(6);
    if (moved) expect((await sight(owner)).zoom).toBe(before.zoom);
    else await expect.poll(() => sight(owner)).toMatchObject({ all: 6, seen: 6 });
  });
}

/** Where the object is from the middle of the view, and whether it is the selected one. */
const fromCentre = (page: Page, id: string) => page.evaluate((wanted) => {
  const { widgets, camera, selectedIds } = (window as unknown as Probe).__remo!;
  const box = widgets.find((widget) => widget.id === wanted);
  return box && { x: Math.round(box.x - camera.x), y: Math.round(box.y - camera.y), selected: selectedIds[0] === wanted };
}, id);
const CENTRED = { x: 0, y: 0, selected: true };

test("a link to an object leads to it in a large room", async ({ browser, baseURL }) => {
  const owner = await person(browser, baseURL!);
  const room = await register(owner, "room-link", { user: "Ольга" });
  const ids: string[] = [];
  for (let index = 0; index < 24; index += 1) {
    const at = { x: (index % 6) * 2600 - 6500, y: Math.floor(index / 6) * 2000 - 3000 };
    ids.push(await seedNote(owner, room.boardId, at, undefined, `Заметка ${index}`));
  }
  await enter(owner, room.slug);
  await saved(owner);
  const whole = (await sight(owner)).zoom;
  for (const id of [ids[23]!, ids[5]!, ids[0]!]) {
    await enter(owner, room.slug, `&select=${id}`);
    await saved(owner);
    await owner.waitForTimeout(400);
    expect(await fromCentre(owner, id)).toEqual(CENTRED);
    // The scale is the one of the whole room, as before: the place is seen among the others.
    expect((await sight(owner)).zoom).toBe(whole);
  }
});

test("a place a person has asked for outlives the arrival of a slow room (UX-174)", async ({ browser, baseURL }) => {
  const { owner, room, net } = await wideRoom(browser, baseURL!);
  const target = await seedNote(owner, room.boardId, { x: 2000, y: 900 }, undefined, "Цель");
  const host = await owner.context().newPage();
  await enter(host, room.slug);
  await saved(host);
  await host.getByRole("button", { name: "Приблизить", exact: true }).click();

  // A link, while somebody edits before the room is here.
  net.state.loading = true;
  await enter(owner, room.slug, `&select=${target}`);
  await expect(people(host, 2)).toBeVisible();
  await seedNote(host, room.boardId, { x: 300, y: 300 }, undefined, "Сосед");
  await expect.poll(async () => (await sight(owner)).all).toBe(1);
  net.loaded();
  await saved(owner);
  await owner.waitForTimeout(400);
  expect(await fromCentre(owner, target)).toEqual(CENTRED);

  // A host: the follower stays with their view.
  net.state.loading = true;
  await enter(owner, room.slug);
  await expect(people(host, 2)).toBeVisible();
  await host.getByRole("button", { name: "Провести", exact: true }).click();
  await host.locator('[data-command="run.follow"]').click();
  await host.getByRole("button", { name: "Позвать всех к себе" }).click();
  await owner.locator(".follow-invite").getByRole("button", { name: "Следовать" }).click();
  const view = (page: Page) => page.evaluate(() => JSON.stringify((window as unknown as Probe).__remo!.camera));
  await expect.poll(async () => (await view(owner)) === (await view(host))).toBe(true);
  net.loaded();
  await saved(owner);
  await owner.waitForTimeout(400);
  expect(await view(owner)).toBe(await view(host));
  await expect(owner.locator(".follow-pill")).toContainText("Вы следуете за");
});
