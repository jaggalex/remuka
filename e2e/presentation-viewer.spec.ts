import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  closeDeckPanel,
  freshBoard,
  openDeckPanel,
  PASSWORD,
  settleCamera,
  startPresentation,
} from "./helpers";

/**
 * The reader's side of a deck show (ADR-337, BUILD-BRIEF §6, §12.3).
 *
 * A reader never gets the panel's format, theme or footer, and on an empty deck the
 * rail has no deck toggle at all. During a show the audience has one control — the
 * stage exit — and no presenter bar; leaving returns to the room while the show runs.
 */

async function inviteViewer(
  page: Page,
  browser: Browser,
  orgId: string,
): Promise<{ context: BrowserContext; viewer: Page; userId: string }> {
  const origin = new URL(page.url()).origin;
  const context = await browser.newContext({ baseURL: origin, locale: "en-US" });
  const email = `e2e-viewer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const registered = await context.request.post("/api/auth/register", {
    data: { email, password: PASSWORD, name: "Viewer" },
  });
  expect(registered.ok(), await registered.text()).toBeTruthy();
  const body = (await registered.json()) as { user: { id: string } };

  const invite = await page.request.post(`/api/orgs/${orgId}/invitations`, { data: { email } });
  expect(invite.ok(), await invite.text()).toBeTruthy();
  const invited = (await invite.json()) as { url: string };
  const accepted = await context.request.post("/api/invitations/accept", {
    data: { token: new URL(invited.url).searchParams.get("invite") },
  });
  expect(accepted.ok(), await accepted.text()).toBeTruthy();

  return { context, viewer: await context.newPage(), userId: body.user.id };
}

async function grantViewer(page: Page, boardId: string, userId: string): Promise<void> {
  const granted = await page.request.post(`/api/boards/${boardId}/grants`, {
    data: { subjectType: "user", subjectId: userId, role: "viewer" },
  });
  expect(granted.ok(), await granted.text()).toBeTruthy();
}

async function openRoomAsReader(viewer: Page, slug: string): Promise<void> {
  await viewer.goto(`/r/${slug}?lang=en&user=Viewer`);
  await expect(viewer.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  await expect(viewer.getByRole("button", { name: "Sticky note", exact: true })).toBeDisabled();
}

const cameraOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { __remo: { camera: unknown } }).__remo.camera);

test("a reader gets a read-only deck and no deck button on an empty deck", async ({ page, browser }) => {
  const account = await freshBoard(page, "presentation-reader");
  const { context, viewer, userId } = await inviteViewer(page, browser, account.orgId);
  try {
    await grantViewer(page, account.boardId, userId);
    await openRoomAsReader(viewer, account.slug);

    // Slides exist, so the toggle is there; the panel is the reader's view of them.
    await openDeckPanel(viewer);
    const panel = viewer.locator(".deck-panel");
    await expect(panel.locator(".deck-readonly")).toHaveText(
      "Only editors, co-owners and the owner can change the deck. You can watch the show when it starts.",
    );
    await expect(panel.locator(".deck-controls")).toHaveCount(0);
    await expect(panel.locator(".deck-theme")).toHaveCount(0);
    await expect(panel.locator(".deck-foot")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Present", exact: true })).toHaveCount(0);
    await expect(panel.locator(".deck-list .deck-card")).toHaveCount(2);
    await closeDeckPanel(viewer);

    // An empty deck is not something a reader can open, so the rail has no toggle.
    const created = await page.request.post(`/api/orgs/${account.orgId}/boards`, {
      data: { title: "Empty deck" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
    const board = (await created.json()) as { board: { id: string; slug: string } };
    await grantViewer(page, board.board.id, userId);
    await openRoomAsReader(viewer, board.board.slug);
    await expect(viewer.locator(".tool-rail-deck")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a late viewer joins the current slide, uses the one stage control and stays after the stop", async ({
  page,
  browser,
}) => {
  const account = await freshBoard(page, "presentation-viewer");
  const { context, viewer, userId } = await inviteViewer(page, browser, account.orgId);
  try {
    await grantViewer(page, account.boardId, userId);
    await openRoomAsReader(viewer, account.slug);

    await startPresentation(page);
    await expect(page.locator(".deck-stage.is-presenter")).toBeVisible();

    const join = viewer.locator(".present-join");
    await expect(join).toBeVisible({ timeout: 10_000 });
    await join.getByRole("button", { name: "Watch", exact: true }).click();

    const audience = viewer.locator(".deck-stage.is-audience");
    await expect(audience).toBeVisible();
    // The audience gets one control, never the presenter's bar (brief §12.3).
    await expect(viewer.locator(".deck-stage-bar")).toHaveCount(0);
    await expect(audience.getByRole("button")).toHaveCount(1);
    const exit = audience.getByRole("button", { name: "Exit · Esc", exact: true });
    const exitGroup = audience.locator(".deck-stage-audience-exit");
    await expect(exit).toBeVisible();
    // The static stage has no chrome; the control appears on its hover/focus corner.
    await expect(exitGroup).toHaveCSS("opacity", "0");
    await exit.hover();
    await expect(exitGroup).toHaveCSS("opacity", "1");
    await expect(audience.getByRole("button", { name: "Next slide" })).toHaveCount(0);
    await expect(audience.getByRole("button", { name: "Notes", exact: true })).toHaveCount(0);
    await expect(viewer.locator(".deck-stage-sr")).toHaveText("Slide 1 of 2");

    // The one control leaves the stage for the room; the show keeps running.
    await exit.click();
    await expect(viewer.locator(".deck-stage")).toHaveCount(0);
    await expect(viewer.locator(".present-join")).toBeVisible();

    // Join again and follow to the second slide: the viewer sees the presented step.
    await viewer.locator(".present-join").getByRole("button", { name: "Watch", exact: true }).click();
    await expect(viewer.locator(".deck-stage.is-audience")).toBeVisible();
    await page.keyboard.press("PageDown");
    await expect(viewer.locator(".deck-stage-sr")).toHaveText("Slide 2 of 2");
    await settleCamera(viewer);
    const watched = await cameraOf(viewer);

    // The presenter stops: the follower stays where the last slide was.
    await page.keyboard.press("Escape");
    await expect(page.locator(".deck-stage")).toHaveCount(0);
    await expect(viewer.locator(".deck-stage")).toHaveCount(0, { timeout: 10_000 });
    await expect(viewer.locator(".present-join")).toHaveCount(0);
    await expect(viewer.locator(".present-follow")).toHaveCount(0);
    expect(await cameraOf(viewer)).toEqual(watched);
  } finally {
    await context.close();
  }
});
