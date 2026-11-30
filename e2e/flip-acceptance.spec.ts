import { expect, test, type Page } from "@playwright/test";
import { freshBoard, register, seedObject, waitForBoardEditor } from "./helpers";

test.describe.configure({ timeout: 120_000 });

/**
 * The §5 acceptance table of ADR-320, on top of the stage scenarios in `flip-sticky.spec.ts`.
 *
 * Those cover one person's flow and the 220 ms turn. These cover what the table adds:
 * two people see one confirmed side without the camera moving, only the chosen section's
 * direct notes change, the command works from the keyboard, a note carried into a shown
 * section shows its answer at once, and typing continues when another person hides the
 * answers.
 */

const side = (page: Page, id: string) =>
  page.evaluate(
    (noteId) =>
      (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
        .__remo.widgets.find((widget) => widget.id === noteId)?.side ?? "front",
    id,
  );

const cameraOf = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number } } })
      .__remo.camera,
  );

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

/** Select a frame by clicking an empty part of its body, above the notes. */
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

/** Run one server command as the signed-in owner, with a fresh idempotency key. */
async function command(
  page: Page,
  boardId: string,
  name: string,
  input: Record<string, unknown>,
) {
  const response = await page.request.post(`/api/boards/${boardId}/commands`, {
    headers: { "Idempotency-Key": `e2e-accept-${Date.now()}-${Math.random()}` },
    data: { command: name, input },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { result: Record<string, unknown> };
}

async function openSection(page: Page, boardId: string) {
  const frameId = await seedObject(page, boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Review",
  });
  const noteId = await seedObject(page, boardId, {
    type: "sticky_note",
    x: -120,
    y: -60,
    width: 160,
    height: 180,
    parentId: frameId,
    content: "Question",
    back: "Answer",
  });
  return { frameId, noteId };
}

test("two people see one confirmed side, and the camera does not move", async ({
  page,
  browser,
}) => {
  const owner = await freshBoard(page, "flip-accept-multi", { template: "empty" });
  const { frameId, noteId } = await openSection(page, owner.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  const viewer = await browser.newContext();
  try {
    const guest = await viewer.newPage();
    const { email } = await register(guest, "flip-accept-viewer");
    const invitation = await page.request.post(`/api/boards/${owner.boardId}/invitations`, {
      data: { email, role: "viewer" },
    });
    expect(invitation.ok()).toBeTruthy();
    const { url } = (await invitation.json()) as { url: string };
    await guest.goto(`/${new URL(url).search}&lang=en`);
    await guest
      .getByRole("dialog", { name: "You are invited" })
      .getByRole("button", { name: "Accept invitation" })
      .click();
    await expect(guest).toHaveURL((current) => current.searchParams.get("room") === owner.boardId);
    await guest.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
    await guest.getByRole("button", { name: "Fit", exact: true }).click();
    await guest.waitForTimeout(500);

    const viewerCamera = await cameraOf(guest);
    const ownerCamera = await cameraOf(page);

    await selectFrame(page, frameId);
    await page
      .locator(".section-answers-bar")
      .getByRole("button", { name: "Show answers to everyone" })
      .click();
    await expect
      .poll(() => side(guest, noteId), { message: "the viewer receives the confirmed side" })
      .toBe("back");
    await expect
      .poll(() => side(page, noteId), { message: "the facilitator sees the same side" })
      .toBe("back");

    // The command changes content only; neither camera is allowed to move.
    expect(await cameraOf(guest)).toEqual(viewerCamera);
    expect(await cameraOf(page)).toEqual(ownerCamera);

    // A reader who comes back sees the confirmed side, not the question.
    await guest.reload();
    await expect(guest.locator(".save-state")).toHaveAttribute("data-state", "saved");
    await guest.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
    await expect.poll(() => side(guest, noteId)).toBe("back");
    await expect(guest.locator(".section-answers-chip").first()).toHaveText("Answers are visible");
    // The facilitator's name is not part of the shared result.
    await expect(guest.locator(".section-answers-chip").first()).not.toContainText(owner.email);
  } finally {
    await viewer.close();
  }
});

test("only the chosen section's direct two-sided notes turn", async ({ page }) => {
  const account = await freshBoard(page, "flip-accept-scope", { template: "empty" });
  const target = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Target",
  });
  const targetBack = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: -120,
    y: -60,
    width: 160,
    height: 180,
    parentId: target,
    content: "Q1",
    back: "A1",
  });
  const targetPlain = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 150,
    y: 100,
    width: 160,
    height: 180,
    parentId: target,
    content: "No back",
  });
  const other = await seedObject(page, account.boardId, {
    type: "frame",
    x: 900,
    y: 0,
    width: 500,
    height: 400,
    title: "Other",
  });
  const otherBack = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 900,
    y: -50,
    width: 160,
    height: 180,
    parentId: other,
    content: "Q2",
    back: "A2",
  });
  // A note of the other section that physically lies over the target one.
  const overlapping = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 0,
    y: 100,
    width: 160,
    height: 180,
    parentId: other,
    content: "Q3",
    back: "A3",
  });
  const nested = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 200,
    height: 160,
    parentId: target,
    title: "Nested",
  });
  const nestedBack = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    parentId: nested,
    content: "Q4",
    back: "A4",
  });
  const outsideBack = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 1600,
    y: 0,
    width: 160,
    height: 180,
    content: "Q5",
    back: "A5",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  await selectFrame(page, target);
  await page
    .locator(".section-answers-bar")
    .getByRole("button", { name: "Show answers to everyone" })
    .click();
  await expect.poll(() => side(page, targetBack)).toBe("back");

  expect(await side(page, targetPlain)).toBe("front");
  expect(await side(page, otherBack)).toBe("front");
  expect(await side(page, overlapping)).toBe("front");
  expect(await side(page, nestedBack)).toBe("front");
  expect(await side(page, outsideBack)).toBe("front");
});

test("the command works from the keyboard and keeps focus", async ({ page }) => {
  const account = await freshBoard(page, "flip-accept-keys", { template: "empty" });
  const { frameId, noteId } = await openSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  await selectFrame(page, frameId);
  const show = page
    .locator(".section-answers-bar")
    .getByRole("button", { name: "Show answers to everyone" });
  await show.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => side(page, noteId)).toBe("back");
  await expect(page.locator(".section-title-strip .section-answers-chip")).toHaveText(
    "Answers are visible",
  );
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
    )
    .toContain("Hide answers from everyone");

  await page.keyboard.press("Space");
  await expect.poll(() => side(page, noteId)).toBe("front");
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
    )
    .toContain("Show answers to everyone");
});

test("a note carried into a shown section answers at once; the last back keeps the state", async ({
  page,
}) => {
  const account = await freshBoard(page, "flip-accept-carry", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Review",
  });
  const carried = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 700,
    y: 0,
    width: 160,
    height: 180,
    content: "Carried",
    back: "Carried answer",
  });
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  await command(page, account.boardId, "board.frame.answers", {
    frameId,
    target: "answers",
  });

  const from = await worldToClient(page, { x: 700, y: 0 });
  const to = await worldToClient(page, { x: 0, y: 0 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 20 });
  await page.mouse.up();
  await expect.poll(() => side(page, carried)).toBe("back");
  await page.waitForTimeout(60);
  const turning = await page.evaluate(
    () =>
      (window as unknown as {
        __remo: { perf: () => { flips?: Array<{ id: string }> } };
      }).__remo.perf().flips ?? [],
  );
  expect(turning.some((flip) => flip.id === carried)).toBe(false);

  // Removing the last back keeps the section in the shown state, with hide and no show.
  await command(page, account.boardId, "board.item.update", {
    id: carried,
    patch: { back: null },
  });
  await expect.poll(() => side(page, carried)).toBe("front");
  await selectFrame(page, frameId);
  const bar = page.locator(".section-answers-bar");
  await expect(bar.getByRole("button", { name: "Hide answers from everyone" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Show answers to everyone" })).toHaveCount(0);
  await expect(bar).toContainText("No two-sided sticky notes in this section");
});

test("typing on the back continues when another person hides the answers", async ({ page }) => {
  const account = await freshBoard(page, "flip-accept-typing", { template: "empty" });
  const { frameId, noteId } = await openSection(page, account.boardId);
  await page.reload();
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  await command(page, account.boardId, "board.frame.answers", {
    frameId,
    target: "answers",
  });
  await expect.poll(() => side(page, noteId)).toBe("back");

  // The selection description follows the visible side, not the hidden question.
  const note = await worldToClient(page, { x: -120, y: -60 });
  await page.mouse.click(note.x, note.y);
  await expect(page.locator(".selection-badge")).toContainText("Answer");
  await expect(page.locator(".selection-badge")).not.toContainText("Question");

  // A double click edits the visible side, which is the back while answers are shown.
  await page.mouse.dblclick(note.x, note.y);
  await expect(page.locator(".inline-editor")).toBeVisible();
  await expect(page.locator(".editor-side-tag")).toContainText("Back side");
  await page.keyboard.press("End");
  await page.keyboard.type("1");
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; backText?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.backText ?? "",
        noteId,
      ),
    )
    .toContain("1");

  // Another facilitator hides the answers while the editor is open.
  await command(page, account.boardId, "board.frame.answers", {
    frameId,
    target: "questions",
  });
  await expect.poll(() => side(page, noteId)).toBe("front");
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(document.activeElement?.closest(".inline-editor"))),
    )
    .toBe(true);
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; backText?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.backText ?? "",
        noteId,
      ),
    )
    .toContain("!");
});
