import { expect, test, type Page } from "@playwright/test";
import { freshBoard, seedObject, waitForBoardEditor } from "./helpers";

/**
 * Space peeks at one sticker's other side for the person looking (ADR-325).
 *
 * The room's side is the section command's (ADR-320); this scenario is only about the
 * local read: it shows the answer, says “Visible only to you”, never reaches the document
 * or another page, and closes on the same key, Escape, a selection change or a confirmed
 * side change.
 */

function worldToClient(page: Page, point: { x: number; y: number }) {
  return page.evaluate((world) => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (world.x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (world.y - probe.camera.y) * probe.camera.zoom,
    };
  }, point);
}

const noteSide = (page: Page, id: string) =>
  page.evaluate(
    (noteId) =>
      (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
        .__remo.widgets.find((widget) => widget.id === noteId)?.side ?? "front",
    id,
  );

const peek = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __remo: { peek: { id: string; side: string } | null } }).__remo
        .peek,
  );


test("Space shows one answer to one person and to no other page", async ({ page }) => {
  const account = await freshBoard(page, "peek-personal", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Review",
  });
  const noteId = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: -120,
    y: -60,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Question",
    back: "Answer",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);

  const point = await worldToClient(page, { x: -120, y: -60 });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([noteId]);

  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).toEqual({ id: noteId, side: "back", confirmed: "front" });
  await expect(page.locator(".selection-badge")).toContainText("Answer");
  await expect(page.locator(".selection-badge")).not.toContainText("Question");
  await expect(page.locator(".badge-peek")).toHaveText("Visible only to you");
  // The room has not changed, and no turn was started.
  expect(await noteSide(page, noteId)).toBe("front");
  await page.waitForTimeout(60);
  const flips = await page.evaluate(
    () =>
      (window as unknown as { __remo: { perf: () => { flips?: unknown[] } } }).__remo.perf()
        .flips ?? [],
  );
  expect(flips).toEqual([]);

  // A second page of the same person is still a different client: no peek there.
  const other = await page.context().newPage();
  try {
    await other.goto(`/?room=${account.boardId}&lang=en`);
    await other.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
    expect(await noteSide(other, noteId)).toBe("front");
    expect(await peek(other)).toBeNull();
  } finally {
    await other.close();
  }

  // The same key closes it; the selection stays.
  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).toBeNull();
  await expect(page.locator(".badge-peek")).toHaveCount(0);
  await expect(page.locator(".selection-badge")).toContainText("Question");
});

test("Escape and a selection change close the peek", async ({ page }) => {
  const account = await freshBoard(page, "peek-close", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Review",
  });
  const noteId = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: -120,
    y: -60,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Question",
    back: "Answer",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);
  const point = await worldToClient(page, { x: -120, y: -60 });
  await page.mouse.click(point.x, point.y);

  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).not.toBeNull();
  await page.keyboard.press("Escape");
  await expect.poll(() => peek(page)).toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([noteId]);

  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).not.toBeNull();
  const empty = await worldToClient(page, { x: 350, y: 0 });
  await page.mouse.click(empty.x, empty.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([]);
  await expect.poll(() => peek(page)).toBeNull();
});

test("a one-sided or multi selection leaves Space alone; a room change closes the peek", async ({
  page,
}) => {
  const account = await freshBoard(page, "peek-scope", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Review",
  });
  const first = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: -120,
    y: -60,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Q1",
    back: "A1",
  });
  const second = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 120,
    y: -60,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Q2",
    back: "A2",
  });
  const plain = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 120,
    y: 120,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "No back",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);

  const plainPoint = await worldToClient(page, { x: 120, y: 120 });
  await page.mouse.click(plainPoint.x, plainPoint.y);
  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).toBeNull();

  const firstPoint = await worldToClient(page, { x: -120, y: -60 });
  const secondPoint = await worldToClient(page, { x: 120, y: -60 });
  await page.mouse.click(firstPoint.x, firstPoint.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(secondPoint.x, secondPoint.y);
  await page.keyboard.up("Shift");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toHaveLength(2);
  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).toBeNull();

  // Back to one note; the room command changes the confirmed side and closes the peek.
  const empty = await worldToClient(page, { x: 350, y: 0 });
  await page.mouse.click(empty.x, empty.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([]);
  await page.mouse.click(firstPoint.x, firstPoint.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([first]);
  await page.keyboard.press("Space");
  await expect.poll(() => peek(page)).toEqual({ id: first, side: "back", confirmed: "front" });
  const response = await page.request.post(`/api/boards/${account.boardId}/commands`, {
    headers: { "Idempotency-Key": `peek-room-${Date.now()}` },
    data: { command: "board.frame.answers", input: { frameId, target: "answers" } },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  await expect.poll(() => noteSide(page, first)).toBe("back");
  await expect.poll(() => peek(page)).toBeNull();
});
