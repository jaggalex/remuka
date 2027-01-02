import { expect, test, type Page } from "@playwright/test";
import { openBoard, register, seedObject, seedNote } from "./helpers";

/**
 * "Tidy up" (ADR-143): a selection becomes even columns, one local transaction, one
 * ⌘Z. The deterministic engine is the same with or without a provider; the fake model
 * in `apps/sync/ai-fake.mjs` supplies labels for the "by meaning" scenario.
 */

interface ProbeWidget {
  id: string;
  type: string;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

interface Geometry {
  camera: { x: number; y: number; zoom: number };
  rect: { left: number; top: number; width: number; height: number };
}

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const probe = (window as unknown as {
      __remo: { camera: Geometry["camera"] };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      camera: probe.camera,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  });
}

function toClient(current: Geometry, world: { x: number; y: number }) {
  return {
    x: current.rect.left + current.rect.width / 2 + (world.x - current.camera.x) * current.camera.zoom,
    y: current.rect.top + current.rect.height / 2 + (world.y - current.camera.y) * current.camera.zoom,
  };
}

async function widgets(page: Page): Promise<ProbeWidget[]> {
  return page.evaluate(
    () => (window as unknown as { __remo: { widgets: ProbeWidget[] } }).__remo.widgets,
  );
}

async function enableAgents(page: Page, orgId: string, boardId: string): Promise<string> {
  const policy = await page.request.put(`/api/orgs/${orgId}/agent-policy`, {
    data: { agentsEnabled: true },
  });
  expect(policy.ok(), await policy.text()).toBeTruthy();
  const created = await page.request.post(`/api/orgs/${orgId}/agents`, {
    data: { name: "Planner" },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const enabled = await page.request.put(`/api/boards/${boardId}/agents`, {
    data: { enabled: true },
  });
  expect(enabled.ok(), await enabled.text()).toBeTruthy();
  return ((await created.json()) as { agent: { id: string } }).agent.id;
}

/** Click the first object, then Shift-click the rest: a marquee can start on a note. */
async function selectAll(page: Page): Promise<void> {
  const rows = await widgets(page);
  expect(rows.length).toBeGreaterThan(0);
  // One marquee from the empty margin of the fitted view: before the first selection
  // there is no arrange bar, so nothing can cover the press (the bar and the rotation
  // handle live above a selection once it exists).
  const canvas = (await page.locator(".layer.overlay").boundingBox())!;
  // Clear of the rail on the left and the header on top.
  await page.mouse.move(canvas.x + 100, canvas.y + 140);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 100, canvas.y + canvas.height - 100, {
    steps: 12,
  });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds.length,
      ),
    )
    .toBe(rows.length);
}

async function openTidyFromBar(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Tidy up", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Tidy up selection" })).toBeVisible();
}

async function runTidy(page: Page): Promise<void> {
  const tidy = page.getByRole("dialog", { name: "Tidy up selection" });
  await tidy.getByRole("button", { name: "Tidy up", exact: true }).click();
  await expect(page.locator(".agent-task-panel[data-tidy]")).toBeVisible({
    timeout: 20_000,
  });
}

test("five scattered notes become one even column and ⌘Z returns them", async ({ page }) => {
  const account = await register(page, "tidy-columns");
  const scattered = [
    { x: -600, y: 300, text: "US-5: ship" },
    { x: 0, y: -200, text: "US-2: cart" },
    { x: 700, y: 500, text: "US-10: refund" },
    { x: -300, y: -500, text: "US-1: browse" },
    { x: 400, y: 0, text: "US-3: pay" },
  ];
  for (const item of scattered) {
    await seedNote(page, account.boardId, { x: item.x, y: item.y }, undefined, item.text);
  }
  await openBoard(page, account.slug);
  await enableAgents(page, account.orgId, account.boardId);
  const before = await widgets(page);
  expect(before).toHaveLength(5);

  await selectAll(page);
  await openTidyFromBar(page);
  await runTidy(page);

  const plan = page.locator(".agent-task-panel[data-tidy]");
  await expect(plan).toContainText("Moves: 5");
  await expect(plan).toContainText("Blocks: US");

  const roomTags = plan.getByRole("region", { name: "Room tags" });
  await expect(roomTags.getByText("This room has no tags yet.")).toBeVisible();
  await roomTags.getByRole("textbox", { name: "New tag" }).fill("Sprint");
  await roomTags.getByRole("button", { name: "Add", exact: true }).click();
  await expect(roomTags.locator(".tag-row")).toContainText("Sprint");
  await expect(roomTags.getByRole("button", { name: "Select (0)", exact: true })).toBeDisabled();
  await expect(plan).toContainText("Moves: 5");

  // The room is the preview (ADR-188): five ghosts at their targets and one hull for the
  // block, drawn over the live notes, which have not moved.
  const drawn = await page.evaluate(
    () =>
      (window as unknown as {
        __remo: { proposal: { moves: unknown[]; blocks: Array<{ type: string }> } | null };
      }).__remo.proposal,
  );
  expect(drawn?.moves).toHaveLength(5);
  expect(drawn?.blocks.filter((block) => block.type === "frame")).toHaveLength(1);
  expect(await widgets(page)).toEqual(before);

  // The panel is not modal: the room still takes a click while the plan is open.
  await expect(page.locator(".rm-dialog-scrim")).toHaveCount(0);
  // An empty spot of the room, inside the fitted view: a click there clears the selection.
  const empty = toClient(await geometry(page), { x: -600, y: -500 });
  await page.mouse.click(empty.x, empty.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([]);
  await expect(plan).toBeVisible();

  await plan.getByRole("button", { name: "Tidy up", exact: true }).click();
  await expect(plan).toContainText("One ⌘Z puts every object back.");
  await plan.getByRole("button", { name: "Show in room" }).click();

  const after = await widgets(page);
  expect(after).toHaveLength(6);
  const frame = after.find((widget) => widget.type === "frame");
  expect(frame).toBeTruthy();
  const notes = after
    .filter((widget) => widget.type === "sticky_note")
    .sort((a, b) => a.y - b.y);
  expect(notes).toHaveLength(5);
  for (const original of before) {
    expect(notes.find(note => note.id === original.id)).toMatchObject({
      width: original.width, height: original.height, text: original.text,
    });
  }
  // One column: every note shares the same centre x, and the reading order is natural.
  const xs = notes.map((note) => note.x);
  expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.5);
  expect(notes.map((note) => note.text)).toEqual([
    "US-1: browse",
    "US-2: cart",
    "US-3: pay",
    "US-5: ship",
    "US-10: refund",
  ]);
  expect(notes.every((note) => note.parentId === frame!.id)).toBe(true);

  // One transaction, one undo: the frame and every move go back together.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await widgets(page)).length).toBe(5);
  const restored = await widgets(page);
  for (const original of before) {
    expect(restored.find((widget) => widget.id === original.id)).toMatchObject({
      x: original.x,
      y: original.y,
    });
  }
});

test("a selected frame is laid out inside itself and the frame does not move", async ({
  page,
}) => {
  const account = await register(page, "tidy-frame");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 900,
    height: 900,
    title: "Lane",
  });
  for (const [index, x] of [-250, 0, 250].entries()) {
    await seedNote(
      page,
      account.boardId,
      { x, y: index * 140 - 120 },
      undefined,
      `US-${index + 1}`,
      frameId,
    );
  }
  await openBoard(page, account.slug);
  await enableAgents(page, account.orgId, account.boardId);
  await expect.poll(async () => (await widgets(page)).length).toBe(4);

  const current = await geometry(page);
  const titlePoint = toClient(current, { x: 0, y: -430 });
  await page.mouse.click(titlePoint.x, titlePoint.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Tidy up", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Tidy up selection" })).toBeVisible();
  await runTidy(page);

  const plan = page.locator(".agent-task-panel[data-tidy]");
  await expect(plan).toContainText("Moves: 3");
  await expect(plan).toContainText("new blocks: 0");
  await plan.getByRole("button", { name: "Tidy up", exact: true }).click();
  await plan.getByRole("button", { name: "Show in room" }).click();

  const after = await widgets(page);
  const frame = after.find((widget) => widget.id === frameId)!;
  expect(frame).toMatchObject({ x: 0, y: 0, width: 900, height: 900 });
  const notes = after.filter((widget) => widget.type === "sticky_note");
  expect(notes).toHaveLength(3);
  for (const note of notes) {
    expect(note.parentId).toBe(frameId);
    expect(Math.abs(note.x)).toBeLessThan(900 / 2 - 80);
    expect(Math.abs(note.y)).toBeLessThan(900 / 2 - 90);
  }
});

test("a model may name the blocks, and the person reads them before applying", async ({
  page,
}) => {
  const account = await register(page, "tidy-meaning");
  const texts = ["FAKE_TIDY_LABELS checkout", "pay by card", "refund flow", "ship it"];
  for (const [index, text] of texts.entries()) {
    await seedNote(page, account.boardId, { x: index * 260 - 400, y: (index % 2) * 200 }, undefined, text);
  }
  await openBoard(page, account.slug);
  await enableAgents(page, account.orgId, account.boardId);

  await selectAll(page);
  await openTidyFromBar(page);
  const tidy = page.getByRole("dialog", { name: "Tidy up selection" });
  await tidy.getByRole("button", { name: "By meaning" }).click();
  await tidy.getByRole("button", { name: "Tidy up", exact: true }).click();

  const plan = page.locator(".agent-task-panel[data-tidy]");
  await expect(plan).toBeVisible({ timeout: 20_000 });
  await expect(plan).toContainText("Blocks: Billing, Flow");
  await expect(plan).toHaveAccessibleName("Tidy up selection");
  await expect(plan).toContainText("Selected: 4 objects");
  await expect(plan.getByRole("button", { name: "By meaning", pressed: true })).toBeVisible();
  // Switching the reading keeps the labels and recomputes only the geometry.
  await plan.getByRole("button", { name: "Grid" }).click();
  await expect(plan).toContainText("Moves: 4");
  await expect.poll(async () => (await widgets(page)).some((widget) => widget.type === "frame")).toBe(false);
});

test("a selection over the ceiling is refused, not previewed", async ({ page }) => {
  const account = await register(page, "tidy-ceiling");
  const ids: string[] = [];
  for (let index = 0; index < 201; index += 1) {
    ids.push(
      await seedNote(
        page,
        account.boardId,
        { x: (index % 20) * 200, y: Math.floor(index / 20) * 200 },
        undefined,
        `Object ${index}`,
      ),
    );
  }
  await openBoard(page, account.slug);
  const agentId = await enableAgents(page, account.orgId, account.boardId);

  const created = await page.request.post(`/api/boards/${account.boardId}/agent-tasks`, {
    data: {
      agentId,
      intent: "Упорядочить выделение",
      skillSlug: "tidy-selection",
      selectionIds: ids,
      budget: { maxTokens: 4_000, maxActions: 900, maxCostUsd: 1 },
    },
  });
  expect(created.status(), await created.text()).toBe(202);
  const task = (await created.json()) as { task: { id: string } };

  await expect
    .poll(
      async () => {
        const row = await page.request.get(`/api/agent-tasks/${task.task.id}`);
        return row.ok() ? ((await row.json()) as { task: { status: string } }).task.status : "";
      },
      { timeout: 30_000 },
    )
    .toBe("failed");
  const row = await page.request.get(`/api/agent-tasks/${task.task.id}`);
  const body = (await row.json()) as { task: { error: string } };
  expect(body.task.error).toContain("PLAN_TOO_LARGE");
  const plan = await page.request.get(`/api/agent-tasks/${task.task.id}/plan`);
  expect(plan.status()).toBe(404);
});

test("without agents a default frame with two or three notes is tidied into a row (UX-099)", async ({ page }) => {
  const account = await register(page, "tidy-no-agents");
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/agent/.test(new URL(request.url()).pathname) && request.method() !== "GET") asked.push(request.url());
  });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame", x: 0, y: 0, width: 640, height: 420, title: "Lane",
  });
  const size = { width: 161, height: 185 };
  await seedNote(page, account.boardId, { x: -120, y: -20 }, size, "one", frameId);
  await seedNote(page, account.boardId, { x: 60, y: 90 }, size, "two", frameId);
  await openBoard(page, account.slug);
  await expect.poll(async () => (await widgets(page)).length).toBe(3);

  const tidy = page.getByRole("dialog", { name: "Tidy up selection" });
  const open = async () => {
    const edge = toClient(await geometry(page), { x: -290, y: 150 });
    await page.mouse.click(edge.x, edge.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Tidy up", exact: true }).click();
    await expect(tidy).toBeVisible();
  };
  const places = async () =>
    (await widgets(page)).filter((widget) => widget.type === "sticky_note").map(({ id, x, y }) => ({ id, x, y }));
  const inOneRow = async (total: number) => {
    const before = await places();
    await open();
    await expect(tidy).toContainText("Selected: 1 object");
    await expect(tidy.getByRole("button", { name: "Tidy up", exact: true })).toBeEnabled();
    await expect(tidy.getByRole("button", { name: "Open agents" })).toHaveCount(0);
    await runTidy(page);
    const plan = page.locator(".agent-task-panel[data-tidy]");
    await expect(plan).toContainText(`Moves: ${total}`);
    expect(await places()).toEqual(before);
    await plan.getByRole("button", { name: "Tidy up", exact: true }).click();
    await plan.getByRole("button", { name: "Show in room" }).click();
    const after = (await places()).sort((a, b) => a.x - b.x);
    expect(new Set(after.map((note) => note.y)).size).toBe(1);
    after.forEach((note, index) => {
      expect(Math.abs(note.x) + size.width / 2).toBeLessThanOrEqual(320);
      if (index) expect(note.x - after[index - 1]!.x).toBeGreaterThan(size.width);
    });
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(places).toEqual(before);
  };
  await inOneRow(2);
  await seedNote(page, account.boardId, { x: 150, y: -60 }, size, "three", frameId);
  await expect.poll(async () => (await places()).length).toBe(3);
  await inOneRow(3);

  // By meaning is the one layout that needs an agent, and it says so; the rest stay open.
  await open();
  await tidy.getByRole("button", { name: "By meaning" }).click();
  await expect(tidy).toContainText("By meaning needs an agent");
  await expect(tidy.getByRole("button", { name: "Tidy up", exact: true })).toBeDisabled();
  await tidy.getByRole("button", { name: "Grid" }).click();
  await expect(tidy.getByRole("button", { name: "Tidy up", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(tidy).toHaveCount(0);
  expect(asked).toEqual([]);
});
