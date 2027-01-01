import { deflateSync, crc32 } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { enableLink, ensureProperties, openBoard, openBoardMenu, openFold, register, seedNote, seedObject, waitForBoardEditor } from "./helpers";

/** The ways out of a room and back, and statuses that say what is true (ADR-375). */

const command = async (page: Page, words: string) => {
  await page.keyboard.press("Control+k");
  await page.locator(".command-search-input").fill(words);
  await page.locator(".command-search-input").press("Enter");
};
const openVersions = async (page: Page) => {
  await command(page, "Versions");
  return page.getByRole("dialog", { name: "Room versions" });
};
const select = (page: Page, id: string) => page.goto(page.url().split("?")[0] + `?lang=en&select=${id}`);

/** A second account with a role in the first one's room. */
async function member(page: Page, owner: { orgId: string; boardId: string }, tag: string, role: string) {
  const account = await register(page, tag);
  const { user } = await (await page.request.get("/api/auth/me")).json();
  return async (manager: Page) => {
    const invite = await manager.request.post(`/api/orgs/${owner.orgId}/invitations`, { data: { email: account.email } });
    const token = new URL((await invite.json()).url).searchParams.get("invite");
    expect((await page.request.post("/api/invitations/accept", { data: { token } })).ok()).toBe(true);
    const grant = await manager.request.post(`/api/boards/${owner.boardId}/grants`, {
      data: { subjectType: "user", subjectId: user.id, role },
    });
    expect(grant.ok()).toBe(true);
  };
}

for (const width of [1440, 390]) {
  test(`help opens beside the room and leads back to it (UX-009, ${width})`, async ({ page, browser }) => {
    const room = await register(page, "ways-help");
    await enableLink(page, room.boardId);
    // The person has only the link: its address is all the access there is.
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    try {
      const guest = await context.newPage();
      await openBoard(guest, room.slug, { user: "Guest" });
      const roomUrl = guest.url();
      const leaks: string[] = [];
      context.on("request", (request) => {
        if (!request.isNavigationRequest() || !request.url().includes("/help/")) return;
        // Inside the help a page may name the one before it, never the room or its id.
        const said = `${request.url().replace(/\?from=[0-9a-f]{16}$/, "")} ${request.headers().referer ?? ""}`;
        if (/\/r\/|from=/.test(said) || said.includes(room.slug)) leaks.push(said);
      });
      await guest.getByRole("button", { name: /^Account and interface/ }).click();
      const [help] = await Promise.all([
        context.waitForEvent("page"),
        guest.locator('[data-command="account.help"]').click(),
      ]);
      const back = help.locator(".help-back");
      await expect(back).toHaveAttribute("href", `/r/${room.slug}`);
      expect(guest.url()).toBe(roomUrl);
      expect(new URL(help.url()).search).toBe("");
      expect(await help.evaluate(() => [document.referrer, window.opener])).toEqual(["", null]);

      await help.locator(".help-category").first().click();
      await help.locator(".help-list a").first().click();
      await help.reload();
      await expect(back).toHaveAttribute("href", `/r/${room.slug}`);
      expect(leaks).toEqual([]);

      // Nothing a stranger can put in a link or in the storage leads elsewhere.
      await help.evaluate(() => sessionStorage.setItem("remo.room.return", "/evil.example"));
      await help.goto("/help/en?from=//evil.example");
      await expect(back).toHaveAttribute("href", "/");

      await help.evaluate((slug) => sessionStorage.setItem("remo.room.return", slug), room.slug);
      await help.reload();
      await back.click();
      await expect(help).toHaveURL(new RegExp(`/r/${room.slug}`));
      await expect(help.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    } finally {
      await context.close();
    }
  });
}

test("a backup from the keyboard keeps focus in the window and Esc closes it (UX-014)", async ({ page }) => {
  const room = await register(page, "ways-backup");
  await seedNote(page, room.boardId, { x: 0, y: 0 }, undefined, "A");
  await openBoard(page, room.slug, { template: "empty" });
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^Export/ }).press("Enter");
  const dialog = page.locator(".export-sheet");
  await dialog.getByRole("radio", { name: /Room backup/ }).press("Space");
  const button = dialog.getByRole("button", { name: "Download backup", exact: true });
  await button.focus();
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  const backup = await download.path();
  await expect(dialog.locator(".export-status.done")).toBeVisible();
  await expect(button).toBeFocused();

  await dialog.locator(".export-import summary").click();
  await dialog.locator('input[type="file"]').setInputFiles(backup);
  const cancel = dialog.locator(".export-import-confirm").getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.locator(".export-restore-content button")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("the external agent's status is its real access, and Disconnect revokes it (UX-122)", async ({ page }) => {
  const room = await register(page, "ways-agent");
  await openBoard(page, room.slug, { template: "empty" });
  const open = async () => {
    await openBoardMenu(page, "propertiesAccess");
    await page.getByRole("menuitem", { name: /Room settings/ }).click();
    return page.getByRole("dialog", { name: "Room settings" }).locator('section[aria-labelledby="room-settings-agent"]');
  };
  const agent = await open();
  await expect(agent).toContainText("Not connected");
  await expect(agent.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const secrets: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const issued = await page.request.post(`/api/boards/${room.boardId}/external-agent-grants`, { data: { mode: "collaborate" } });
    expect(issued.status()).toBe(201);
    secrets.push((await issued.json()).secret);
  }
  const use = async () => Promise.all(secrets.map(async (secret) =>
    (await page.request.get("/api/external-agent/capabilities", { headers: { authorization: `Bearer ${secret}` } })).status()));
  expect(await use()).toEqual([200, 200]);

  await open();
  await expect(agent.getByRole("status")).toContainText("Connected · grants: 2");
  await agent.getByRole("button", { name: "Disconnect" }).press("Enter");
  await expect(agent.getByRole("status")).toHaveText("Not connected");
  await expect(agent.getByRole("button", { name: "Configure…" })).toBeFocused();
  expect(await use()).toEqual([401, 401]);
});

test("Quiz is in Run and in search, and says what it needs (UX-031)", async ({ page }) => {
  const room = await register(page, "ways-quiz");
  await openBoard(page, room.slug, { template: "empty" });
  await waitForBoardEditor(page);
  const row = page.locator('[role="menu"] [data-command="run.quiz"]');
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toContainText("Needs two-sided sticky notes in a section");
  await page.keyboard.press("Escape");

  const parentId = await seedObject(page, room.boardId, { type: "frame", x: 0, y: 0, width: 500, height: 400, title: "Rivers" });
  await seedObject(page, room.boardId, {
    type: "sticky_note", x: 0, y: 0, width: 160, height: 180, parentId, content: "Longest?", back: "Nile",
  });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(row).toContainText("Section “Rivers”");
  await page.keyboard.press("Escape");
  await command(page, "quiz");
  await expect(page.locator(".deck-stage.is-presenter")).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __remo: { quiz: { frameId: string } | null } }).__remo.quiz?.frameId)).toBe(parentId);
});

test("agent settings and versions lead on, and say who may (UX-033, UX-038)", async ({ page, browser }) => {
  const room = await register(page, "ways-roles", { title: "Plans" });
  await openBoard(page, room.slug, { template: "empty" });
  const versions = await openVersions(page);
  // Two tabs of one link, opened at once, both know their room, and no record is left behind.
  const link = versions.locator(".help-link");
  const tabs: Page[] = [];
  page.context().on("page", (tab) => tabs.push(tab));
  await link.click({ button: "middle" });
  await link.click({ button: "middle" });
  await expect.poll(() => tabs.length).toBe(2);
  for (const tab of tabs) {
    await expect(tab.locator(".help-back")).toHaveAttribute("href", `/r/${room.slug}`);
    await tab.close();
  }
  expect(await page.evaluate(() => localStorage.getItem("remo.room.handoff"))).toBeNull();
  await versions.getByRole("button", { name: /^Room settings/ }).click();
  await expect(page.getByRole("dialog", { name: "Room settings" }).getByRole("switch").first()).toBeVisible();
  await page.keyboard.press("Escape");

  await command(page, "agent settings");
  await expect(page.locator(".org-ai-settings")).toBeVisible();
  const bar = page.locator(".org-room-return");
  await expect(page.locator(`a[href="/r/${room.slug}"]`)).toHaveCount(1);
  await bar.getByRole("button", { name: "Give access…" }).click();
  await page.getByRole("dialog", { name: "External agent" }).press("Escape");
  await bar.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/r/${room.slug}`));
  // Another room in this tab: an address typed later must not lead to the first one.
  const copy = await page.request.post(`/api/boards/${room.boardId}/duplicate`, { data: { title: "Other" } });
  const { board } = await copy.json() as { board: { slug: string } };
  await openBoard(page, board.slug);
  expect(await page.evaluate(() => sessionStorage.getItem("remo.room.return"))).toBeNull();

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    const peer = await context.newPage();
    await (await member(peer, room, "ways-editor", "editor"))(page);
    await openBoard(peer, room.slug);
    const off = await openVersions(peer);
    await expect(off).toContainText("The room's owner or a co-owner can turn it on.");
    await expect(off.getByRole("button", { name: /^Room settings/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("objects and the room have names, not ids (UX-074, UX-075)", async ({ page }) => {
  const room = await register(page, "ways-names", { title: "Квартал" });
  const note = await seedNote(page, room.boardId, { x: 0, y: 0 }, undefined, "Idea");
  const shape = { type: "shape", width: 100, height: 100, content: "" };
  const a = await seedObject(page, room.boardId, { ...shape, x: 300, y: 0 });
  const b = await seedObject(page, room.boardId, { ...shape, x: 600, y: 0 });
  await openBoard(page, room.slug);
  await ensureProperties(page);
  await expect(page.locator("aside.inspector")).toContainText("Квартал");
  await expect(page.locator("aside.inspector")).not.toContainText("Untitled");

  const png = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 40;
    canvas.getContext("2d")!.fillRect(0, 0, 40, 40);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const uploaded = await page.request.post(`/api/boards/${room.boardId}/files`, {
    multipart: { file: { name: "схема.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }, uploadId: "ways-names-1" },
  });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const image = (await uploaded.json()).objectId as string;

  await select(page, note);
  await waitForBoardEditor(page);
  await ensureProperties(page);
  await openFold(page, "Name and link");
  const options = page.locator(".link-panel select option");
  await expect(options.filter({ hasText: "схема.png" })).toHaveCount(1);
  const labels = await options.allTextContents();
  for (const id of [a, b, image]) expect(labels.join("\n")).not.toContain(id);
  expect(labels).toEqual(expect.arrayContaining(["Shape · 1", "Shape · 2"]));
});

test("a copy is named in the language of the interface (UX-121)", async ({ page }) => {
  const room = await register(page, "ways-copy", { title: "Квартал" });
  await openBoard(page, room.slug, { lang: "ru", template: "empty" });
  await command(page, "создать копию");
  await expect(page.getByRole("button", { name: /^Меню комнаты: Квартал \(копия\)/ })).toBeVisible({ timeout: 20_000 });
});

/** An 8 × 8 picture of one colour: every shade is a file of its own. */
function png(shade: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const rows = Buffer.alloc(200, shade);
  for (let row = 0; row < 8; row += 1) rows[row * 25] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0])),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("file names are asked once, when the list is open (UX-074)", async ({ page }) => {
  const room = await register(page, "ways-heads");
  const upload = async (n: number) => {
    const sent = await page.request.post(`/api/boards/${room.boardId}/files`, {
      multipart: { file: { name: `frame-${n}.png`, mimeType: "image/png", buffer: png(n) }, uploadId: `ways-heads-${n}` },
    });
    expect(sent.status(), await sent.text()).toBe(201);
  };
  for (let n = 1; n <= 9; n += 1) await upload(n);
  const note = await seedNote(page, room.boardId, { x: -900, y: -900 }, undefined, "Idea");
  let heads = 0;
  page.on("request", (request) => { if (request.method() === "HEAD") heads += 1; });
  const quiet = async (expected: number) => {
    await page.waitForTimeout(700);
    expect(heads).toBe(expected);
  };

  await openBoard(page, room.slug);
  await select(page, note);
  await waitForBoardEditor(page);
  await quiet(0);
  await ensureProperties(page);
  await quiet(0);

  const named = page.locator(".link-panel select option", { hasText: /^frame-\d+\.png$/ });
  await openFold(page, "Name and link");
  await expect(named).toHaveCount(9);
  await quiet(9);

  const summary = page.locator("details.name-link-fold > summary");
  await summary.click();
  await summary.click();
  await expect(named).toHaveCount(9);
  // Another object arrives, then another picture: only the new picture is a question.
  await seedNote(page, room.boardId, { x: -900, y: -600 }, undefined, "Other");
  await expect(page.locator(".link-panel select option", { hasText: "Other" })).toHaveCount(1);
  await quiet(9);
  await upload(10);
  await expect(named).toHaveCount(10);
  await quiet(10);

  // The selection goes and comes back.
  const place = await page.evaluate((id) => {
    const probe = (window as unknown as { __remo: {
      camera: { x: number; y: number; zoom: number };
      widgets: Array<{ id: string; x: number; y: number }>;
    } }).__remo;
    const note = probe.widgets.find((widget) => widget.id === id)!;
    const box = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return {
      x: box.left + box.width / 2 + (note.x - probe.camera.x) * probe.camera.zoom,
      y: box.top + box.height / 2 + (note.y - probe.camera.y) * probe.camera.zoom,
    };
  }, note);
  await page.mouse.click(place.x + 300, place.y);
  await expect(page.locator(".link-panel")).toHaveCount(0);
  await page.mouse.click(place.x, place.y);
  await openFold(page, "Name and link");
  await expect(named).toHaveCount(10);
  await quiet(10);
});

test("a click on the window's text keeps Esc and Tab in the window (UX-014)", async ({ page }) => {
  const room = await register(page, "ways-click");
  await seedNote(page, room.boardId, { x: 0, y: 0 }, undefined, "A");
  await openBoard(page, room.slug, { template: "empty" });
  const dialog = page.locator(".export-sheet");
  const inside = () => dialog.evaluate((node) => node.contains(document.activeElement));
  const open = async () => {
    await openBoardMenu(page);
    await page.getByRole("menuitem", { name: /^Export/ }).press("Enter");
    await expect(dialog).toBeVisible();
  };

  await open();
  await dialog.locator("h2").click();
  expect(await inside()).toBe(true);
  await page.keyboard.press("Shift");
  expect(await dialog.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe("none");
  await page.keyboard.press("Shift+Tab");
  expect(await inside()).toBe(true);
  await dialog.locator("h2").click();
  await page.keyboard.press("Tab");
  expect(await inside()).toBe(true);
  await dialog.locator("h2").click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await open();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download PNG", exact: true }).dblclick({ delay: 60 }),
  ]);
  await download.path();
  await expect(dialog.locator(".export-status.done")).toBeVisible();
  expect(await inside()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("signing out leaves no room behind in the browser (UX-009)", async ({ page }) => {
  const room = await register(page, "ways-out");
  await openBoard(page, room.slug, { template: "empty" });
  const records = () => page.evaluate(() =>
    [sessionStorage.getItem("remo.room.return"), localStorage.getItem("remo.room.handoff")]);
  await command(page, "agent settings");
  await expect(page.locator(".org-room-return")).toBeVisible();
  await page.locator(".org-room-return").getByRole("link").click();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  await page.evaluate((slug) => localStorage.setItem("remo.room.handoff", JSON.stringify([{ id: "1", room: slug }])), room.slug);
  expect((await records())[0]).toBe(room.slug);
  await command(page, "sign out");
  await expect.poll(records).toEqual([null, null]);
  await page.reload();
  await expect(page.locator("#root")).not.toBeEmpty();
  await page.waitForTimeout(1_000);
  expect(await records()).toEqual([null, null]);
});
