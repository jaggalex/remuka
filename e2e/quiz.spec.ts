import { expect, test, type Page } from "@playwright/test";
import { freshBoard, register, seedObject, waitForBoardEditor } from "./helpers";

/**
 * Quiz mode: one card at a time, revealed to the room (ADR-326).
 *
 * The section command still owns the confirmed side (ADR-320); a quiz is presentation
 * state in awareness with two extra fields, `cardId` and `reveal`. These scenarios pin
 * the walk: reading order, Space reveals then advances, arrows move, Escape ends, a
 * second page watches the same card, and the document is never written.
 */

const quiz = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __remo: {
            quiz: { frameId: string; cardId: string; reveal: boolean } | null;
          };
        }
      ).__remo.quiz,
  );

const quizCard = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __remo: { quizCard: { cardId: string; side: string } | null };
        }
      ).__remo.quizCard,
  );

/** The confirmed side of a note; a quiz must never change it. */
const noteSide = (page: Page, id: string) =>
  page.evaluate(
    (noteId) =>
      (
        window as unknown as {
          __remo: { widgets: Array<{ id: string; side?: string }> };
        }
      ).__remo.widgets.find((widget) => widget.id === noteId)?.side ?? "front",
    id,
  );

async function selectFrame(page: Page, frameId: string) {
  const point = await page.evaluate((id) => {
    const probe = (window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ id: string; x: number; y: number; width: number; height: number }>;
      };
    }).__remo;
    const frame = probe.widgets.find((widget) => widget.id === id);
    if (!frame) throw new Error("no section");
    const world = { x: frame.x - frame.width / 2 + 40, y: frame.y - frame.height / 2 + 40 };
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (world.x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (world.y - probe.camera.y) * probe.camera.zoom,
    };
  }, frameId);
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([frameId]);
}

/** A section with two rows of two-sided notes, seeded in an order the geometry ignores. */
async function quizSection(page: Page, name: string) {
  const account = await freshBoard(page, name, { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 700,
    height: 500,
    title: "Review",
  });
  const note = (id: string, x: number, y: number) =>
    seedObject(page, account.boardId, {
      type: "sticky_note",
      x,
      y,
      width: 160,
      height: 180,
      parentId: frameId,
      content: `Q ${id}`,
      back: `A ${id}`,
    });
  // Seeded out of order on purpose: reading order comes from the canvas, not the writes.
  const third = await note("third", -120, 120);
  const first = await note("first", -220, -80);
  const second = await note("second", 60, -80);
  const oneSided = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 240,
    y: 120,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "No answer",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);
  return { account, frameId, first, second, third, oneSided };
}

test("Space reveals the answer and then moves; the arrows walk the section", async ({ page }) => {
  const { frameId, first, second, third } = await quizSection(page, "quiz-walk");
  await selectFrame(page, frameId);

  const bar = page.locator(".section-answers-bar");
  const start = bar.getByRole("button", { name: /^Quiz/ });
  const hint = "Anyone can peek at a card before you show the answer.";
  await expect(bar.getByText(hint)).toBeVisible();
  await expect(start).toHaveAccessibleDescription(hint);
  await start.click();

  // A quiz runs on the deck stage: the counter and the reveal are the presenter bar's.
  const stage = page.locator(".deck-stage.is-presenter");
  const count = stage.locator(".deck-stage-count");
  const reveal = stage.locator(".deck-stage-reveal");
  await expect(stage).toBeVisible();
  // The first card is the top-left note, not the first one written.
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: first, reveal: false });
  await expect(count).toHaveText("Card 1 of 3");
  await expect(reveal).toHaveText("Show answer");
  await expect.poll(() => quizCard(page)).toEqual({ cardId: first, side: "front" });

  // Space reveals the answer to the room; the document keeps the question.
  await page.keyboard.press("Space");
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: first, reveal: true });
  await expect.poll(() => quizCard(page)).toEqual({ cardId: first, side: "back" });
  await expect(count).toHaveText("Card 1 of 3");
  await expect(reveal).toHaveText("Next");
  expect(await noteSide(page, first)).toBe("front");

  // A second Space moves on, and the next card starts with its question.
  await page.keyboard.press("Space");
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: second, reveal: false });
  await expect.poll(() => quizCard(page)).toEqual({ cardId: second, side: "front" });
  await expect(count).toHaveText("Card 2 of 3");
  await expect(reveal).toHaveText("Show answer");

  // The arrows belong to the quiz while it runs: they move cards, never the camera.
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: third, reveal: false });
  await expect(count).toHaveText("Card 3 of 3");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: first, reveal: false });
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => quiz(page)).toEqual({ frameId, cardId: third, reveal: false });

  // Escape ends it, and the card draws its confirmed side again.
  await page.keyboard.press("Escape");
  await expect.poll(() => quiz(page)).toBeNull();
  await expect.poll(() => quizCard(page)).toBeNull();
  await expect(stage).toHaveCount(0);
});

test("a second page watches the same card, and the room's side never changes", async ({
  page,
}) => {
  const { account, frameId, first } = await quizSection(page, "quiz-follow");
  await selectFrame(page, frameId);

  const other = await page.context().newPage();
  try {
    await other.goto(`/r/${account.slug}?lang=en`);
    await other.waitForFunction(() =>
      Boolean((window as unknown as { __remo?: unknown }).__remo),
    );

    await page
      .locator(".section-answers-bar")
      .getByRole("button", { name: /^Quiz/ })
      .click();
    const stage = page.locator(".deck-stage.is-presenter");
    await expect(stage.locator(".deck-stage-count")).toHaveText("Card 1 of 3");

    // The second page chooses to watch; it fits the same card without a document write.
    const join = other.locator(".present-join");
    await expect(join).toContainText("is presenting");
    await join.getByRole("button", { name: "Watch" }).click();
    await expect(other.locator(".deck-stage.is-audience")).toBeVisible();
    await expect(other.locator(".deck-stage-bar")).toHaveCount(0);
    await expect(other.locator(".deck-stage-sr")).toHaveText("Card 1 of 3");
    await expect.poll(() => quiz(other)).toEqual({ frameId, cardId: first, reveal: false });
    await expect
      .poll(() => quizCard(other), { message: "the follower paints the question" })
      .toEqual({ cardId: first, side: "front" });
    expect(await noteSide(other, first)).toBe("front");

    // The reveal reaches the follower, and only the reveal.
    await page.keyboard.press("Space");
    await expect
      .poll(() => quizCard(other), { message: "the follower paints the answer" })
      .toEqual({ cardId: first, side: "back" });
    expect(await noteSide(other, first)).toBe("front");

    await page.keyboard.press("Escape");
    await expect.poll(() => quiz(other)).toBeNull();
    await expect.poll(() => quizCard(other)).toBeNull();
    await expect(other.locator(".deck-stage")).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test("a viewer gets no quiz button and only watches", async ({ page, browser }) => {
  const { account, frameId } = await quizSection(page, "quiz-viewer");
  const viewer = await browser.newContext();
  try {
    const guest = await viewer.newPage();
    const { email } = await register(guest, "quiz-viewer-guest");
    const invitation = await page.request.post(`/api/boards/${account.boardId}/invitations`, {
      data: { email, role: "viewer" },
    });
    expect(invitation.ok()).toBeTruthy();
    const { url } = (await invitation.json()) as { url: string };
    await guest.goto(`/${new URL(url).search}&lang=en`);
    await guest
      .getByRole("dialog", { name: "You are invited" })
      .getByRole("button", { name: "Accept invitation" })
      .click();
    await expect(guest).toHaveURL((current) => current.pathname === `/r/${account.slug}`);
    await guest.waitForFunction(() =>
      Boolean((window as unknown as { __remo?: unknown }).__remo),
    );
    await guest.getByRole("button", { name: "Fit", exact: true }).click();
    await guest.waitForTimeout(400);
    await selectFrame(guest, frameId);

    // The section command and the quiz are both facilitator actions: a viewer has no bar.
    await expect(guest.locator(".section-answers-bar")).toHaveCount(0);
    await expect(guest.getByRole("button", { name: /^Quiz/ })).toHaveCount(0);
  } finally {
    await viewer.close();
  }
});

test("the quiz bar fits a 390 px screen and the sheet opens it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { frameId } = await quizSection(page, "quiz-narrow");
  await selectFrame(page, frameId);

  // At 390 the section command lives in the bottom sheet.
  const sheet = page.locator(".section-answers-sheet");
  await expect(sheet.getByText("Anyone can peek at a card before you show the answer.")).toBeInViewport();
  await sheet.getByRole("button", { name: /^Quiz/ }).click();

  const stage = page.locator(".deck-stage.is-presenter");
  const bar = page.locator(".deck-stage-bar");
  // The phone bar is icon-only: the card counter keeps its numbers, not its words.
  await expect(stage.locator(".deck-stage-count")).toHaveText("1 / 3");
  await expect(stage.locator(".deck-stage-sr")).toHaveText("Card 1 of 3");
  const overflow = await bar.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow, "the bar never scrolls sideways").toBeLessThanOrEqual(1);
  const box = await bar.boundingBox();
  expect(box!.width, "the bar stays on the screen").toBeLessThanOrEqual(390);
  expect(box!.x, "the bar stays on the screen").toBeGreaterThanOrEqual(0);

  // The keys still work on a narrow screen.
  await page.keyboard.press("Space");
  await expect.poll(() => quiz(page)).toMatchObject({ reveal: true });
});
