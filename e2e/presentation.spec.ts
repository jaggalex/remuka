import { expect, test, type Page } from "@playwright/test";
import {
  addSticky,
  closeDeckPanel,
  ensureProperties,
  freshBoard,
  openDeckPanel,
  openFold,
  PASSWORD,
  settleCamera,
  startPresentation,
} from "./helpers";

/** The presenter bar rests after three idle seconds; a pointer move wakes it. */
async function wakeStageBar(page: Page): Promise<void> {
  await page.mouse.move(200, 200);
  await expect(page.locator(".deck-stage-bar")).not.toHaveClass(/is-idle/);
}

test("the deck panel takes a named selection, reorders it and starts the show", async ({ page }) => {
  await freshBoard(page, "present-object");
  const id = await addSticky(page);
  await ensureProperties(page);

  const inspector = page.locator(".inspector");
  await openFold(page, "Name and link");
  await inspector.getByLabel("Name").fill("Intro note");
  await page.keyboard.press("Enter");
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  // The panel names the object by its name now, and its ID is in ⋯ → Info (ADR-236).
  await expect(inspector.locator(".inspector-title")).toHaveText("Intro note");
  await inspector.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Info/ }).click();
  await expect(page.locator(".info-card .object-id")).toHaveText(id);
  await page.keyboard.press("Escape");

  // The deck opens from the rail and reads the selection the canvas already has; the
  // two template frames are slides from the start.
  await openDeckPanel(page);
  await expect(page.locator(".deck-count")).toHaveText("2 slides");
  const cards = page.locator(".deck-list .deck-card");
  await expect(cards).toHaveCount(2);

  const addSelection = page.locator(".deck-foot").getByRole("button", { name: /^Add selection/ });
  await expect(addSelection).toHaveText("Add selection");
  // The deck sheet owns the narrow screen: the selected object's sticker sheet is
  // hidden while the panel is open, so the footer is a real pointer target.
  await addSelection.click();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(2)).toContainText("Intro note");

  // The sorter's own "Move up" is the same order the document holds.
  await cards.nth(2).getByRole("button", { name: "Move up", exact: true }).click();
  await expect(cards.nth(1)).toContainText("Intro note");
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });

  // "Present" starts the show and closes the panel in one action.
  await page.locator(".deck-foot").getByRole("button", { name: "Present", exact: true }).click();
  await expect(page.locator(".deck-panel")).toHaveCount(0);
  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();
  await expect(stage.locator(".deck-stage-count")).toHaveText("1 / 3");
  await page.keyboard.press("Escape");
  await expect(page.locator(".deck-stage")).toHaveCount(0);
});

test("Run on an empty deck opens the empty panel for an editor", async ({ page }) => {
  await freshBoard(page, "present-empty", { template: "empty" });
  await startPresentation(page);
  // With no slides there is nothing to show: the editor gets the panel's empty state.
  const panel = page.locator(".deck-panel");
  await expect(panel).toBeVisible();
  await expect(page.locator(".deck-stage")).toHaveCount(0);
  const empty = panel.locator(".deck-empty");
  await expect(empty).toContainText("Build a deck from slides");
  await expect(empty.getByRole("button", { name: "Slide", exact: true })).toBeVisible();
  await closeDeckPanel(page);
});

test("starts from Run, ends on the last slide and restores the camera", async ({ page }) => {
  await freshBoard(page, "presentation");
  await settleCamera(page);
  // Capture the camera after the template has settled: that is the view the presenter
  // expects back when the show stops.
  const before = await page.evaluate(
    () => (window as unknown as { __remo: { camera: unknown } }).__remo.camera,
  );

  await startPresentation(page);
  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();
  // The run row starts the show directly: no panel, only the stage's own chrome.
  await expect(page.locator(".deck-panel")).toHaveCount(0);
  await expect(page.locator(".deck-stage-bar")).toBeVisible();
  // The stage replaces the board, not a canvas over it: at the header's coordinates
  // the stage is what receives the pointer, so no topbar or rail shows through.
  expect(
    await page.evaluate(() =>
      Boolean(document.elementFromPoint(window.innerWidth / 2, 40)?.closest(".deck-stage")),
    ),
  ).toBe(true);

  const bar = page.locator(".deck-stage-bar");
  await wakeStageBar(page);
  await expect(stage.locator(".deck-stage-count")).toHaveText("1 / 2");
  await expect(bar.getByRole("button", { name: "Previous slide" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Next slide" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Notes", exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Exit", exact: true })).toBeVisible();

  // PageDown pages the presenter's steps (ADR-108); the deck stops on its last slide.
  await page.keyboard.press("PageDown");
  await expect(stage.locator(".deck-stage-count")).toHaveText("2 / 2");
  await expect(bar.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await expect(page.locator(".deck-stage-hint")).toContainText("Last slide");
  await page.keyboard.press("PageDown");
  await expect(stage.locator(".deck-stage-count")).toHaveText("2 / 2");

  await page.keyboard.press("Escape");
  await expect(page.locator(".deck-stage")).toHaveCount(0);
  const after = await page.evaluate(
    () => (window as unknown as { __remo: { camera: unknown } }).__remo.camera,
  );
  expect(after).toEqual(before);
});

test("a second session cannot start another presentation", async ({ page, browser }) => {
  const account = await freshBoard(page, "present-two", { user: "Sess" });
  await startPresentation(page);
  await expect(page.locator(".deck-stage.is-presenter")).toBeVisible();

  const second = await browser.newContext();
  const other = await second.newPage();
  try {
    const login = await other.request.post("/api/auth/login", {
      data: { email: account.email, password: PASSWORD },
    });
    expect(login.ok(), await login.text()).toBeTruthy();
    await other.goto(`/r/${account.slug}?lang=en`);
    await expect(other.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });

    // The second session sees the live presentation before it tries to start its own.
    await expect(other.locator(".present-join")).toContainText("Sess");
    await expect(other.locator(".deck-stage")).toHaveCount(0);

    await startPresentation(other);
    await expect(other.locator(".canvas-notice")).toContainText("already running");
    await expect(other.locator(".deck-stage")).toHaveCount(0);
    await expect(other.locator(".present-join")).toContainText("Sess");
  } finally {
    await second.close();
  }
});

test("the deck panel's Escape returns focus to the rail toggle", async ({ page }) => {
  await freshBoard(page, "present-focus");
  await openDeckPanel(page);
  await closeDeckPanel(page);
});
