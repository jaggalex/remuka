import { expect, test, type WebSocket } from "@playwright/test";
import { enableLink, register, seedNote } from "./helpers";

// T0 baseline for the existing room link. A tour grant must pass the same checks.
test("a link guest cannot read team comments and loses live access on revocation", async ({ page, browser }) => {
  const account = await register(page, "tour-revoke");
  const base = `/api/boards/${account.boardId}`;
  const widgetId = await seedNote(page, account.boardId, { x: 0, y: 0 });
  const marker = "TeamOnlyCommentT0";
  const created = await page.request.post(base + "/comments", {
    data: { anchor: { kind: "widget", widgetId }, body: marker },
  });
  expect(created.status(), await created.text()).toBe(201);
  expect(await (await page.request.get(base + "/comments")).text()).toContain(marker);
  await enableLink(page, account.boardId);

  const outsider = await browser.newContext();
  try {
    await register(await outsider.newPage(), "tour-outsider");
    const denied = await outsider.request.get(base + "/comments");
    expect(denied.status()).toBe(403);
    expect(await denied.text()).not.toContain(marker);
  } finally {
    await outsider.close();
  }

  const visitor = await browser.newContext({ locale: "en-US" });
  try {
    const guest = await visitor.newPage();
    const sockets: WebSocket[] = [];
    let leaked = false;
    guest.on("websocket", (socket) => {
      if (!new URL(socket.url()).pathname.startsWith("/sync/")) return;
      sockets.push(socket);
      socket.on("framereceived", ({ payload }) => {
        if (payload.toString().includes(marker)) leaked = true;
      });
    });
    await guest.goto(`/r/${account.slug}?lang=en`);
    await guest.getByRole("button", { name: "Enter room", exact: true }).click();
    await expect(guest.locator(".rm-readonly")).toContainText(/View only/);
    await expect(guest.locator(".layer.overlay")).toBeVisible();
    const denied = await guest.request.get(base + "/comments");
    expect(denied.status()).toBe(401);
    expect(await denied.text()).not.toContain(marker);
    await expect(guest.locator("body")).not.toContainText(marker);
    await expect.poll(() => sockets.some((socket) => !socket.isClosed())).toBe(true);
    const live = sockets.find((socket) => !socket.isClosed())!;
    const revoke = await page.request.put(base + "/link", { data: { enabled: false } });
    expect(revoke.ok(), await revoke.text()).toBeTruthy();
    await expect.poll(() => live.isClosed()).toBe(true);
    const inactive = guest.getByText("This link is inactive", { exact: true });
    await expect(inactive).toBeVisible();
    expect((await guest.request.get(base + "/access")).status()).toBe(404);
    await expect(guest.locator(".layer.overlay, .workspace")).toHaveCount(0);
    await guest.reload();
    await expect(inactive).toBeVisible();
    await expect(guest.locator(".layer.overlay")).toHaveCount(0);
    expect(leaked).toBe(false);
  } finally {
    await visitor.close();
  }
});
