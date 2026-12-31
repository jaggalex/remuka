import { 
readFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { test, expect } from "@playwright/test";
import {
  ensureProperties,
  addComment,
  addSticky,
  applyDefaultTableLayout,
  freshBoard,
  openBoard,
  openBoardMenu,
  openComments,
  register,
  seedConnector,
  seedNote,
  seedObject,
  setAccountLanguage,
} from "./helpers";

test("offers the only frame without selecting it or changing the default export scope", async ({ page }) => {
  const room = await register(page, "export-only-frame");
  const frame = await seedObject(page, room.boardId, {
    type: "frame", title: "Sprint", x: 0, y: 0, width: 400, height: 240,
  });
  await seedNote(page, room.boardId, { x: 0, y: 0 }, undefined, "Inside", frame);
  await seedNote(page, room.boardId, { x: 900, y: 0 }, undefined, "Outside");
  await openBoard(page, room.slug, { template: "empty" });
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  const dialog = page.locator(".export-sheet");
  // A card can fit the window while a label paints across its neighbour.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const clipped = await dialog.getByRole("radio").evaluateAll(choices => choices.flatMap(choice => {
      const bounds = choice.getBoundingClientRect();
      return Array.from(choice.children).filter(label => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return Array.from(range.getClientRects()).some(rect => rect.width > 0 &&
          (rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom));
      }).map(label => label.textContent);
    }));
    expect(clipped, `export option text at ${width}px`).toEqual([]);
  }
  await expect(dialog.getByRole("radio", { name: /Selection/ })).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: /Whole room.*3 objects/ })).toBeChecked();
  const frameScope = dialog.getByRole("radio", { name: /Frame.*“Sprint”/ });
  await expect(frameScope).toBeEnabled();
  await frameScope.click();
  await expect(frameScope).toBeChecked();
  await expect(dialog.locator(".export-note").filter({ hasText: "2 objects" })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download PNG" }).click(),
  ]);
  const png = await buffer(await download.createReadStream());
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
});

test("exports a PNG and downloads and restores a backup with a Cyrillic filename", async ({ page }) => {
  const title = "План «Ёж»";
  const account = await register(page, "export", { title });
  await openBoard(page, account.slug, { template: "empty" });
  await addSticky(page);
  await openComments(page);
  await addComment(page, "Reviewed before export");
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(page.locator(".comments-list li")).toHaveCount(0);
  await page.locator(".comments-panel").getByRole("button", { name: "Close" }).click();

  // A real download, not a mocked canvas: the browser renderer is part of the product.
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await page.locator(".export-dialog .export-scopes .export-choice", { hasText: "Whole room" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator(".export-sheet").getByRole("button", { name: "Download PNG", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.png$/);
  await expect(page.locator(".export-status.done")).toBeVisible({ timeout: 20_000 });

  const dialog = page.locator(".export-sheet");
  await dialog.getByRole("radio", { name: /Room backup/ }).click();
  const [backup] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download backup", exact: true }).click(),
  ]);
  expect(backup.suggestedFilename()).toBe("план-ёж.remuka-backup.json");
  const contents = await readFile(await backup.path());
  const bundle = JSON.parse(contents.toString());
  expect(bundle.manifest).toMatchObject({ format: "remo.board.backup", title });
  expect(bundle.comments).toMatchObject([{
    resolvedAt: expect.any(String),
    comments: [{ body: "Reviewed before export" }],
  }]);

  await expect(dialog.getByRole("radiogroup", { name: "What to export" })).toHaveCount(0);
  await dialog.getByRole("radio", { name: /^PNG/ }).click();
  const restore = dialog.locator(".export-import summary");
  await expect(restore).toBeInViewport({ ratio: 1 });
  await restore.press("Enter");
  await expect(restore).toBeFocused();
  await dialog.locator(".export-import input[type=file]").setInputFiles({
    name: backup.suggestedFilename(),
    mimeType: "application/json",
    buffer: contents,
  });
  await expect(page.locator(".export-import-confirm")).toContainText("Replace the whole room");
  await page.getByRole("button", { name: "Replace the room" }).click();
  await expect(page.locator(".canvas-notice")).toContainText("restored from the backup");
});

test("a room backup restores the rotation angle (T18)", async ({ page }) => {
  const account = await register(page, "export-rotation");
  await openBoard(page, account.slug, { template: "empty" });
  const id = await seedObject(page, account.boardId, {
    type: "sticky_note",
    x: 0,
    y: 0,
    width: 160,
    height: 180,
    content: "Идея",
    rotation: -12,
  });
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
  await expect
    .poll(() =>
      page.evaluate(
        (widgetId) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; rotation: number }> } }).__remo.widgets.find(
            (widget) => widget.id === widgetId,
          )?.rotation ?? null,
        id,
      ),
    )
    .toBe(-12);

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  const dialog = page.locator(".export-sheet");
  await dialog.getByRole("radio", { name: /Room backup/ }).click();
  const [backup] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download backup", exact: true }).click(),
  ]);
  const contents = await readFile(await backup.path());
  await expect(dialog.getByRole("radiogroup", { name: "What to export" })).toHaveCount(0);
  await dialog.locator(".export-import summary").click();
  await dialog.locator(".export-import input[type=file]").setInputFiles({
    name: backup.suggestedFilename(),
    mimeType: "application/json",
    buffer: contents,
  });
  await page.getByRole("button", { name: "Replace the room" }).click();
  await expect(page.locator(".canvas-notice")).toContainText("restored from the backup");
  await expect
    .poll(() =>
      page.evaluate(
        (widgetId) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; rotation: number }> } }).__remo.widgets.find(
            (widget) => widget.id === widgetId,
          )?.rotation ?? null,
        id,
      ),
    )
    .toBe(-12);
});

test("exports a selection with the line between the selected objects", async ({ page }) => {
  const account = await register(page, "export-selection-line");
  const left = await seedNote(page, account.boardId, { x: -150, y: 0 });
  const right = await seedNote(page, account.boardId, { x: 150, y: 0 });
  const line = await seedConnector(page, account.boardId, left, right);
  await openBoard(page, account.slug);
  // The board fits itself to the seeded content after load; take the camera once it
  // settles, as gestures.spec.ts does, or the marquee lands on a stale projection.
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  await page.waitForTimeout(400);

  // A marquee over the pair: the line comes with it (ADR-138).
  const view = await page.evaluate(() => {
    const probe = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number } } })
      .__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      camera: probe.camera,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  });
  const toClient = (world: { x: number; y: number }) => ({
    x: view.rect.left + view.rect.width / 2 + (world.x - view.camera.x) * view.camera.zoom,
    y: view.rect.top + view.rect.height / 2 + (world.y - view.camera.y) * view.camera.zoom,
  });
  // Fitted viewport shows ~±255 world units; keep the marquee inside it.
  const corner = toClient({ x: -226, y: -100 });
  const opposite = toClient({ x: 226, y: 100 });
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(opposite.x, opposite.y, { steps: 12 });
  await page.mouse.up();

  const selected = await page.evaluate(
    () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
  );
  expect(selected).toEqual(expect.arrayContaining([left, right, line]));

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await page.locator(".export-dialog .export-choice", { hasText: "Selection" }).click();
  await page.locator(".export-dialog .export-choice", { hasText: "PDF" }).click();
  // Two notes and the line: a scope of three objects means the line is in the picture.
  await expect(page.locator(".export-dialog .export-note")).toContainText("3 objects");

  const downloadPromise = page.waitForEvent("download");
  await page.locator(".export-sheet").getByRole("button", { name: "Download PDF", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  await expect(page.locator(".export-status.done")).toBeVisible({ timeout: 20_000 });
});

test("exports a PNG with comment pins and the legend", async ({ page }) => {
  await freshBoard(page, "export-comments");
  await addSticky(page);
  await openComments(page);
  await addComment(page, "Please review this");
  await page.locator(".comments-panel").getByRole("button", { name: "Close" }).click();

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await page.locator(".export-dialog .export-scopes .export-choice", { hasText: "Whole room" }).click();
  await expect(page.locator(".export-comments input")).not.toBeChecked();
  await page.locator(".export-comments input").check();
  const downloadPromise = page.waitForEvent("download");
  await page.locator(".export-sheet").getByRole("button", { name: "Download PNG", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.png$/);
  await expect(page.locator(".export-status.done")).toBeVisible({ timeout: 20_000 });
});


test("the exported legend names the place of a discussion as the panel does (ADR-377)", async ({ page }) => {
  // The words are painted, so the test reads what the page paints.
  await page.addInitScript(() => {
    const painted: string[] = [];
    Object.assign(window, { painted });
    const { fillText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.fillText = function (...args: Parameters<typeof fillText>) {
      if (/^#\d/.test(args[0])) painted.push(args[0]);
      return fillText.apply(this, args);
    };
  });
  const account = await freshBoard(page, "export-places", { template: "empty" });
  const shape = await seedObject(page, account.boardId, { type: "shape", x: 0, y: 0, width: 400, height: 300 });
  const note = await seedNote(page, account.boardId, { x: 0, y: 400 }, undefined, "Idea");
  for (const anchor of [{ kind: "widget", widgetId: shape }, { kind: "widget", widgetId: note }, { kind: "point", x: 0, y: 200 }]) {
    const made = await page.request.post(`/api/boards/${account.boardId}/comments`, { data: { anchor, body: "Check" } });
    expect(made.ok(), await made.text()).toBe(true);
  }
  for (const [lang, names] of [
    ["en", ["on a point on the canvas", "on the shape", "on the sticky note “Idea”"]],
    ["ru", ["к стикеру «Idea»", "к точке на холсте", "к фигуре"]],
  ] as const) {
    await setAccountLanguage(page, lang);
    await openBoard(page, account.slug, { lang });
    await expect(page.locator(".comment-pin")).toHaveCount(3);
    await openBoardMenu(page);
    await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
    await page.locator(".export-dialog .export-scopes .export-choice", { hasText: lang === "ru" ? "Вся комната" : "Whole room" }).click();
    await page.locator(".export-comments input").check();
    const download = page.waitForEvent("download");
    await page.locator(".export-sheet").getByRole("button", { name: /PNG/ }).last().click();
    await download;
    const painted = await page.evaluate(() => (window as unknown as { painted: string[] }).painted);
    expect([...new Set(painted.map((line) => line.replace(/^#\d+\s+/, "")))].sort()).toEqual([...names].sort());
  }
});

test("exports a table grid and carries its layout in the backup", async ({ page }) => {
  const account = await register(page, "export-table");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Section",
  });
  const noteId = await seedNote(
    page,
    account.boardId,
    { x: 0, y: 0 },
    undefined,
    "Inside",
    frameId,
  );
  await openBoard(page, account.slug);
  await page.waitForFunction(
    (id) =>
      (window as unknown as { __remo?: { widgets?: Array<{ id: string }> } }).__remo?.widgets?.some(
        (widget) => widget.id === id,
      ),
    frameId,
  );
  const point = await page.evaluate((id) => {
    const probe = (window as unknown as {
      __remo: { widgets: Array<{ id: string; x: number; y: number; height: number }>; camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const frame = probe.widgets.find((widget) => widget.id === id)!;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (frame.x - probe.camera.x) * probe.camera.zoom,
      y:
        rect.top +
        rect.height / 2 +
        (frame.y - frame.height / 2 + 24 - probe.camera.y) * probe.camera.zoom,
    };
  }, frameId);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(
    (id) =>
      (window as unknown as { __remo?: { selectedIds?: string[] } }).__remo?.selectedIds?.includes(
        id,
      ),
    frameId,
  );
  await ensureProperties(page);
  await page.locator(".section-panel").getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  await expect(page.locator(".section-axis-row")).toHaveCount(3);

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await page.locator(".export-dialog .export-scopes .export-choice", { hasText: "Whole room" }).click();
  const pngPromise = page.waitForEvent("download");
  await page.locator(".export-sheet").getByRole("button", { name: "Download PNG", exact: true }).click();
  const png = await pngPromise;
  expect(png.suggestedFilename()).toMatch(/\.png$/);
  const pngBytes = await readFile(await png.path());
  expect(pngBytes.length).toBeGreaterThan(1000);
  await expect(page.locator(".export-status.done")).toBeVisible({ timeout: 20_000 });

  const dialog = page.locator(".export-sheet");
  await dialog.getByRole("radio", { name: /Room backup/ }).click();
  const [backup] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download backup", exact: true }).click(),
  ]);
  const bundle = JSON.parse((await readFile(await backup.path())).toString());
  expect(bundle.widgets[frameId].layout).toMatchObject({ kind: "table" });
  expect(bundle.widgets[noteId].cell).toEqual(expect.objectContaining({ rowId: expect.any(String) }));
});
