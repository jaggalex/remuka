import { 
expect, test, type Page } from "@playwright/test";
import { layoutTable, type Widget } from "@remo/model";
import {
  ensureProperties,
  applyDefaultTableLayout,
  openBoard,
  settleCamera,
  waitForBoardEditor,
  PASSWORD,
  register,
  seedNote,
  seedObject,
  startPresentation,
  openFold,
} from "./helpers";

interface ProbeWidget {
  id: string;
  type: string;
  title?: string | null;
  text?: string | null;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  cell?: { rowId: string; columnId: string } | null;
  layout?: {
    columns?: Array<{ id: string; title: string; size?: string | number }>;
    rows?: Array<{ id: string; title: string; size?: string | number }>;
    spans?: Array<{ rowId: string; columnId: string; rowSpan: number; columnSpan: number }>;
    active?: boolean;
    appearance?: {
      borders?: Record<string, unknown>;
      paddings?: Record<string, unknown>;
    };
  } | null;
}

async function widgets(page: Page): Promise<ProbeWidget[]> {
  return page.evaluate(
    () => (window as unknown as { __remo: { widgets: ProbeWidget[] } }).__remo.widgets,
  );
}

async function screenPoint(page: Page, world: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (y - probe.camera.y) * probe.camera.zoom,
    };
  }, world);
}

async function selectSeededFrame(page: Page, frameId: string): Promise<void> {
  await waitForBoardEditor(page);
  await page.waitForFunction((id) => (window as unknown as {
    __remo?: { widgets: ProbeWidget[] };
  }).__remo?.widgets.some((widget) => widget.id === id), frameId);
  // The initial fit can still change the projection after widgets arrive over the socket.
  await settleCamera(page);
  const frame = (await widgets(page)).find((widget) => widget.id === frameId)!;
  const point = await screenPoint(page, { x: frame.x, y: frame.y - frame.height / 2 + 24 });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([frameId]);
}

/** A frame with one note inside, opened as a two-column table. */
async function openTable(page: Page, tag: string, second = false) {
  const account = await register(page, tag);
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
  const secondId = second
    ? await seedNote(page, account.boardId, { x: 200, y: 0 }, { width: 80, height: 80 }, "Second", frameId)
    : null;
  await openBoard(page, account.slug);
  await selectSeededFrame(page, frameId);
  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  await expect(panel.locator(".section-axis-row")).toHaveCount(3);
  return { account, frameId, noteId, secondId, panel };
}

async function makeRoomForTableEdges(page: Page) {
  const zoom = page.locator(".rm-zoom-value");
  const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
  const percent = async () => Number.parseInt(await zoom.innerText(), 10);
  // Allow space for an added axis while the properties panel is open.
  for (let step = 0; step < 12 && await percent() > 100; step++) await zoomOut.click();
  await expect.poll(percent).toBeLessThanOrEqual(100);
}


/**
 * Move a second note into "Column 2 × Row 1" with the cell command in the panel, so the
 * table has two filled cells: an empty cell is not a presentation step (ADR-201).
 */
async function fillColumnTwo(page: Page, noteId: string, frameId: string) {
  const note = (await widgets(page)).find((widget) => widget.id === noteId)!;
  const point = await screenPoint(page, { x: note.x, y: note.y });
  await page.mouse.click(point.x, point.y);
  const cellPanel = page.locator(".table-cell-panel");
  await expect(cellPanel).toBeVisible();
  await cellPanel.locator("select").selectOption({ label: "Column 2 × Row 1" });
  await cellPanel.getByRole("button", { name: "Move", exact: true }).click();
  await expect
    .poll(async () => {
      const all = await widgets(page);
      const section = all.find((widget) => widget.id === frameId)!;
      return all.find((widget) => widget.id === noteId)?.cell?.columnId === section.layout?.columns?.[1]?.id;
    })
    .toBe(true);
}

async function appendAxis(page: Page, kind: "column" | "row") {
  const column = kind === "column";
  const header = page.getByRole("button", { name: column ? /^Columns:/ : /^Rows:/ }).last();
  await header.press("Shift+F10");
  const menu = page.getByRole("menu", { name: column ? /^Column “/ : /^Row “/ });
  await menu.getByRole("menuitem", { name: column ? "Insert column right" : "Insert row below", exact: true }).click();
}

test("turns a section into a table and deletes it without its objects", async ({ page }) => {
  const account = await register(page, "table-panel");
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
  await selectSeededFrame(page, frameId);

  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await expect(panel).toBeVisible();

  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  const columnGroup = panel.locator(".section-axis-group").first();
  const rowGroup = panel.locator(".section-axis-group").nth(1);
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(2);
  await expect(rowGroup.locator(".section-axis-row")).toHaveCount(1);

  await appendAxis(page, "column");
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(3);

  await panel.getByRole("button", { name: "Delete section", exact: true }).click();
  const after = await widgets(page);
  expect(after.find((widget) => widget.id === frameId)).toBeUndefined();
  expect(after.find((widget) => widget.id === noteId)!.parentId).toBeNull();

  await page.keyboard.press("Meta+z");
  const restored = await widgets(page);
  expect(restored.find((widget) => widget.id === frameId)).toBeDefined();
  expect(restored.find((widget) => widget.id === noteId)!.parentId).toBe(frameId);
});

test("deleting an axis with objects asks and moves them to a neighbour", async ({ page }) => {
  const account = await register(page, "table-axis-delete");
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
  await selectSeededFrame(page, frameId);

  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  const columnGroup = panel.locator(".section-axis-group").first();
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(2);

  await columnGroup.locator(".section-axis-row").first().click();
  await panel.getByRole("button", { name: "Delete column", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Delete column");
  await expect(dialog).toContainText("The column holds 1 object");
  await dialog.getByRole("radio", { name: /Move right/ }).check();
  await dialog.getByRole("button", { name: "Delete column", exact: true }).click();

  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(1);
  await expect(columnGroup.locator(".section-axis-row").first()).toHaveAttribute(
    "aria-label",
    /1 object/,
  );
  expect((await widgets(page)).find((widget) => widget.id === noteId)!.parentId).toBe(frameId);

  await page.keyboard.press("Meta+z");
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(2);
});

test("a table header edits its title and opens the axis menu", async ({ page }) => {
  const account = await register(page, "table-header");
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
  await selectSeededFrame(page, frameId);

  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  const columnGroup = panel.locator(".section-axis-group").first();
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(2);

  const firstHeader = page.getByRole("button", { name: "Columns: Column 1" });
  await firstHeader.click();
  await expect(panel.getByLabel("Axis name")).toHaveValue("Column 1");

  await firstHeader.dblclick();
  const editor = page.locator(".table-header-editor");
  await expect(editor).toBeVisible();
  await editor.fill("Now");
  await editor.press("Enter");
  await expect(page.getByRole("button", { name: "Columns: Now" })).toBeVisible();
  await expect(columnGroup.locator(".section-axis-row").first()).toContainText("Now");

  let nowHeader = page.getByRole("button", { name: "Columns: Now" });
  if ((await nowHeader.getAttribute("aria-pressed")) !== "true") await nowHeader.click();
  await nowHeader.click();
  const menu = page.getByRole("menu", { name: "Column “Now”", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.locator(".context-menu-title")).toHaveText("Column “Now”");
  await expect(menu.getByRole("menuitem", { name: /^Rename/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor).toHaveValue("Now");
  await editor.press("Escape");
  await nowHeader.press("Shift+F10");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Insert column right", exact: true }).click();
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(3);

  nowHeader = page.getByRole("button", { name: "Columns: Now" });
  await nowHeader.press("Shift+F10");
  const moves = menu.locator(".rm-menu-pair");
  await expect(moves.getByRole("menuitem", { name: "Move left", exact: true })).toBeDisabled();
  const moveRight = moves.getByRole("menuitem", { name: "Move right", exact: true });
  await menu.getByRole("menuitem", { name: "Insert column right", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(moveRight).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(nowHeader).toBeFocused();
  await expect(columnGroup.locator(".section-axis-row").nth(1)).toContainText("Now");

  await nowHeader.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: /^Rename/ })).toBeFocused();
  const sizeItem = menu.getByRole("menuitem", { name: "Size…", exact: true });
  await sizeItem.focus();
  await page.keyboard.press("Enter");
  const sizeDialog = page.getByRole("dialog").filter({ hasText: "Width of column" });
  await expect(sizeDialog).toBeVisible();
  const width = sizeDialog.getByLabel("Width", { exact: true });
  await width.fill("480");
  await width.press("Enter");
  await expect.poll(async () =>
    (await widgets(page)).find((widget) => widget.id === frameId)?.layout?.columns?.find((axis) => axis.title === "Now")?.size,
  ).toBe(480);
  await page.keyboard.press("Escape");
  await expect(nowHeader).toBeFocused();
  await expect(panel.getByLabel("Axis name")).toHaveValue("Now");
  await panel.locator(".axis-size-anchor").getByRole("button").click();
  await expect(sizeDialog).toBeVisible();
  await sizeDialog.getByRole("radio", { name: "Wide", exact: true }).click();
  await expect(panel.locator(".axis-size-anchor").getByRole("button")).toBeVisible();
  await page.keyboard.press("Escape");

  await nowHeader.press("Shift+F10");
  await menu.getByRole("menuitem", { name: "More", exact: true }).click();
  await page
    .getByRole("menu", { name: "More", exact: true })
    .getByRole("menuitemcheckbox", { name: "Vertical header", exact: true })
    .click();
  await expect(panel.getByRole("checkbox", { name: "Vertical header" })).toBeChecked();

  await nowHeader.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: /^Delete column…/ })).toHaveAttribute("aria-keyshortcuts", "Delete");
  await expect(menu.getByRole("menuitem", { name: /^Rename/ })).toBeFocused();
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("The column holds 1 object");
  await dialog.getByRole("radio", { name: /Move right/ }).check();
  await dialog.getByRole("button", { name: "Delete column", exact: true }).click();
  await expect(columnGroup.locator(".section-axis-row")).toHaveCount(2);
  expect((await widgets(page)).find((widget) => widget.id === noteId)!.parentId).toBe(frameId);
});




test("drops an object into another cell and undoes it in one step", async ({ page }) => {
  const { frameId, noteId } = await openTable(page, "table-drop-cell");
  const mirror = page.locator(".table-mirror table");
  await expect(mirror).toHaveCount(1);
  await expect(mirror.getByRole("columnheader", { name: "Column 1" })).toHaveCount(1);
  await expect(mirror.getByRole("columnheader", { name: "Column 2" })).toHaveCount(1);
  await expect(mirror.getByRole("rowheader", { name: "Row 1" })).toHaveCount(1);
  await expect(mirror.getByRole("cell", { name: /Inside/ })).toHaveCount(1);
  const live = page.locator(".table-mirror[role='status']");
  await expect(live).toContainText("Table 2 × 1.");
  await page.getByRole("button", { name: "Columns: Column 1" }).click();
  await expect(live).toContainText("Column 1");

  const columnAssignment = async () => {
    const all = await widgets(page);
    const frame = all.find((widget) => widget.id === frameId);
    const note = all.find((widget) => widget.id === noteId);
    return {
      columns: frame?.layout?.columns?.map((column) => column.id),
      columnId: note?.cell?.columnId,
    };
  };
  const before = (await widgets(page)).find((widget) => widget.id === noteId)!;
  const { columns } = await columnAssignment();
  expect(columns).toEqual([expect.any(String), expect.any(String)]);
  const [firstColumn, secondColumn] = columns!;
  expect(before.cell?.columnId).toBe(firstColumn);
  await settleCamera(page);
  const from = await screenPoint(page, { x: before.x, y: before.y });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const target = await cellPoint(page, frameId, 0, 1);
  await page.mouse.move(target.x, target.y, { steps: 12 });
  const preview = page.locator(".table-drop-cell");
  await expect(preview).toBeVisible();
  const bounds = (await preview.boundingBox())!;
  expect(Math.abs(bounds.x + bounds.width / 2 - target.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(bounds.y + bounds.height / 2 - target.y)).toBeLessThanOrEqual(2);
  await page.mouse.up();

  await expect.poll(columnAssignment).toEqual({ columns, columnId: secondColumn });

  await page.keyboard.press("Meta+z");
  await expect.poll(columnAssignment).toEqual({ columns, columnId: firstColumn });
});

test("moves a selected object to a named cell from the panel", async ({ page }) => {
  const { frameId, noteId } = await openTable(page, "table-move-cell");
  const note = (await widgets(page)).find((widget) => widget.id === noteId)!;
  const point = await screenPoint(page, { x: note.x, y: note.y });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([noteId]);

  const cellPanel = page.locator(".table-cell-panel");
  await expect(cellPanel).toBeVisible();
  await cellPanel.locator("select").selectOption({ label: "Column 2 × Row 1" });
  await cellPanel.getByRole("button", { name: "Move", exact: true }).click();

  await expect
    .poll(async () => {
      const all = await widgets(page);
      const frame = all.find((widget) => widget.id === frameId)!;
      const moved = all.find((widget) => widget.id === noteId)!;
      return moved.cell?.columnId === frame.layout?.columns?.[1]?.id;
    })
    .toBe(true);
  await expect(cellPanel.getByRole("button", { name: "Move", exact: true })).toBeDisabled();
});


test("presents a table cell by cell in row order", async ({ page }) => {
  const { frameId, secondId } = await openTable(page, "table-present", true);
  await fillColumnTwo(page, secondId!, frameId);
  await startPresentation(page);

  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();
  // The stage counts slides; a table's cells are steps inside one slide (ADR-337).
  const count = stage.locator(".deck-stage-count");
  const step = stage.locator(".deck-stage-step");
  await expect(count).toHaveText("1 / 1");
  await expect(step).toHaveText("Column “Column 1” · row “Row 1” · 1 of 2");
  // The cell ring is painted on the slide, not a DOM box over the board.
  await expect(page.locator(".present-cell-focus")).toHaveCount(0);

  // PageDown pages the presenter's steps; the arrow keys keep panning (ADR-108).
  await page.keyboard.press("PageDown");
  await expect(step).toHaveText("Column “Column 2” · row “Row 1” · 2 of 2");
  await expect(count).toHaveText("1 / 1");
  await page.keyboard.press("PageUp");
  await expect(step).toHaveText("Column “Column 1” · row “Row 1” · 1 of 2");

  await page.keyboard.press("Escape");
  await expect(page.locator(".deck-stage")).toHaveCount(0);
  await expect(page.locator(".present-cell-focus")).toHaveCount(0);
});


test("a follower follows the presented cell step", async ({ page, browser }) => {
  const { account, frameId, secondId } = await openTable(page, "table-follow", true);
  await fillColumnTwo(page, secondId!, frameId);
  await startPresentation(page);
  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();
  await page.keyboard.press("PageDown");
  await expect(stage.locator(".deck-stage-step")).toContainText("Column “Column 2”");

  const second = await browser.newContext();
  const other = await second.newPage();
  try {
    const login = await other.request.post("/api/auth/login", {
      data: { email: account.email, password: PASSWORD },
    });
    expect(login.ok(), await login.text()).toBeTruthy();
    await other.goto(`/r/${account.slug}?lang=en`);
    await expect(other.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    const join = other.locator(".present-join");
    await expect(join).toBeVisible();
    await join.getByRole("button", { name: "Watch", exact: true }).click();

    // The follower gets the same clean stage: the audience has one exit, no step bar.
    await expect(other.locator(".deck-stage.is-audience")).toBeVisible();
    await expect(other.locator(".deck-stage-bar")).toHaveCount(0);
    // The cell ring is part of the picture; the step change must repaint that picture.
    await other.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const before = await other.locator(".deck-stage-canvas").screenshot();
    await page.keyboard.press("PageUp");
    await expect(stage.locator(".deck-stage-step")).toContainText("Column “Column 1”");
    await expect
      .poll(
        async () =>
          Buffer.compare(await other.locator(".deck-stage-canvas").screenshot(), before),
        { timeout: 15_000 },
      )
      .not.toBe(0);
    await expect(other.locator(".present-cell-focus")).toHaveCount(0);
  } finally {
    await second.close();
  }
});

test("the section is its table and the table grows from its own edges (ADR-201)", async ({
  page,
}) => {
  const { frameId } = await openTable(page, "table-edges");
  await makeRoomForTableEdges(page);
  const section = async () => (await widgets(page)).find((widget) => widget.id === frameId)!;
  const before = await section();
  const corner = { x: before.x - before.width / 2, y: before.y - before.height / 2 };

  // "+ Column" at the right edge adds an axis; the section grows from the same corner.
  await page.getByRole("button", { name: "Add a column at the right" }).click();
  await expect.poll(async () => (await section()).width).toBeGreaterThan(before.width);
  const grown = await section();
  expect(grown.x - grown.width / 2).toBeCloseTo(corner.x, 5);
  expect(grown.y - grown.height / 2).toBeCloseTo(corner.y, 5);

  await page.getByRole("button", { name: "Add a row at the bottom" }).click();
  await expect.poll(async () => (await section()).height).toBeGreaterThan(grown.height);

  // A "+" between two headers inserts a column in the middle.
  await page.getByRole("button", { name: /Insert a column between/ }).first().click();
  await expect
    .poll(async () => (await section()).layout?.columns?.length)
    .toBe(4);

  // The note never leaves its cell: it is inside the section, right of the row headers.
  const note = (await widgets(page)).find((widget) => widget.parentId === frameId)!;
  const box = await section();
  expect(note.x - note.width / 2).toBeGreaterThanOrEqual(box.x - box.width / 2 + 128);
  expect(note.x + note.width / 2).toBeLessThanOrEqual(box.x + box.width / 2);
});

test("a header boundary sets a manual width and a double click returns to Auto", async ({
  page,
}) => {
  const { frameId } = await openTable(page, "table-resize");
  const column = () =>
    widgets(page).then(
      (all) =>
        (all.find((widget) => widget.id === frameId)!.layout as {
          columns: Array<{ id: string; size?: unknown }>;
        }).columns[0]!,
    );
  // An interior boundary, not the last one: the handle has to sit above the header
  // hit area, or only the outer edge of the table can be resized.
  const handle = page.getByRole("separator", { name: /Width of column/ }).first();
  await settleCamera(page);
  await handle.hover({ trial: true });
  const box = (await handle.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  expect(
    await page.evaluate((point) => document.elementFromPoint(point.x, point.y)?.className, at),
  ).toContain("table-resize");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 80, at.y, { steps: 4 });
  await expect(page.locator(".table-resize-value")).toContainText("px");
  await page.mouse.up();
  await expect.poll(async () => typeof (await column()).size).toBe("number");
  await handle.focus();
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(async () => typeof (await column()).size).toBe("number");
  await handle.dblclick();
  await expect.poll(async () => (await column()).size).toBeUndefined();
});

test("deletes an empty axis without asking about zero objects", async ({ page }) => {
  const { panel } = await openTable(page, "table-empty-axis");
  const rowGroup = panel.locator(".section-axis-group").nth(1);
  await expect(rowGroup.locator(".section-axis-row")).toHaveCount(1);

  await appendAxis(page, "row");
  await expect(rowGroup.locator(".section-axis-row")).toHaveCount(2);

  const rowHeader = page.getByRole("button", { name: "Rows: Row 2" });
  // The header can sit under the floating tool rail on a narrow CI viewport; focus it
  // and open its menu from the keyboard instead of forcing a pointer click through it.
  if ((await rowHeader.getAttribute("aria-pressed")) !== "true") {
    await rowHeader.focus();
    await page.keyboard.press("Space");
  }
  await rowHeader.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Row “Row 2”", exact: true });
  await expect(menu).toBeVisible();
  // The menu's Delete is the same action as the keyboard shortcut; clicking it avoids
  // relying on focus moving into a menu that is still animating on a slow runner.
  await menu.getByRole("menuitem", { name: /^Delete/ }).click();
  await expect(rowGroup.locator(".section-axis-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Rows: Row 1" })).toBeFocused();
  await page.keyboard.down("Delete");
  await page.keyboard.up("Delete");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rowGroup.locator(".section-axis-row")).toHaveCount(1);
});


test("auto size can be turned off and back on", async ({ page }) => {
  const { frameId, noteId } = await openTable(page, "table-auto-size");
  await page.getByRole("button", { name: "Columns: Column 1" }).click();
  const panel = page.locator(".section-panel");
  await panel.locator(".axis-size-anchor").getByRole("button").click();
  const sizeDialog = page.getByRole("dialog").filter({ hasText: "Width of column" });
  await expect(sizeDialog).toBeVisible();
  await sizeDialog.getByText("Manual", { exact: true }).click();
  await page.keyboard.press("Escape");

  const frozen = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!
    .columns![0]!.size;
  expect(typeof frozen).toBe("number");

  const note = (await widgets(page)).find((widget) => widget.id === noteId)!;
  const point = await screenPoint(page, { x: note.x, y: note.y });
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press("Delete");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns![0]!.size;
    })
    .toBe(frozen);

  const firstHeader = page.getByRole("button", { name: "Columns: Column 1" });
  await expect(firstHeader).toHaveAttribute("aria-pressed", "false");
  await firstHeader.click();
  await expect(firstHeader).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByLabel("Axis name")).toHaveValue("Column 1");
  await panel.locator(".axis-size-anchor").getByRole("button").click();
  await page
    .getByRole("dialog").filter({ hasText: "Width of column" })
    .getByText("Auto", { exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns![0]!.size;
    })
    .toBeUndefined();
});


/** The screen point at the centre of one cell, from the same geometry the canvas uses. */
async function cellPoint(page: Page, frameId: string, row: number, column: number) {
  const all = await widgets(page);
  const frame = all.find((widget) => widget.id === frameId)!;
  const grid = layoutTable(frame as unknown as Widget, all as unknown as Widget[])!;
  const rowEntry = grid.rows[row]!;
  const columnEntry = grid.columns[column]!;
  return screenPoint(page, {
    x: columnEntry.x + columnEntry.width / 2,
    y: rowEntry.y + rowEntry.height / 2,
  });
}

test("selects a range, merges it and splits it again", async ({ page }) => {
  const { frameId } = await openTable(page, "table-merge");
  await appendAxis(page, "row");

  const first = await cellPoint(page, frameId, 1, 0);
  await page.mouse.click(first.x, first.y);
  const second = await cellPoint(page, frameId, 1, 1);
  await page.keyboard.down("Shift");
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up("Shift");

  const bar = page.locator(".table-range-bar");
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Merge", exact: true }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.spans ?? [];
    })
    .toEqual([{ rowId: expect.any(String), columnId: expect.any(String), rowSpan: 1, columnSpan: 2 }]);

  await page.mouse.click(first.x, first.y);
  await expect(bar.getByRole("button", { name: "Split", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "Split", exact: true }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.spans;
    })
    .toBeUndefined();
});

test("the size popover owns Delete and does not delete the section", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-size-guard");
  await page.getByRole("button", { name: "Columns: Column 1" }).click();
  await panel.locator(".axis-size-anchor").getByRole("button").click();
  await expect(page.getByRole("dialog").filter({ hasText: "Width of column" })).toBeVisible();
  await page.keyboard.press("Delete");
  await expect
    .poll(async () => (await widgets(page)).some((widget) => widget.id === frameId))
    .toBe(true);
});

test("an object inside a cell keeps its own selection", async ({ page }) => {
  const { noteId } = await openTable(page, "table-cell-object");
  const note = (await widgets(page)).find((widget) => widget.id === noteId)!;
  const point = await screenPoint(page, { x: note.x, y: note.y });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([noteId]);
});

test("merge is one undo step", async ({ page }) => {
  const { frameId } = await openTable(page, "table-merge-undo");
  await appendAxis(page, "row");
  const first = await cellPoint(page, frameId, 1, 0);
  const second = await cellPoint(page, frameId, 1, 1);
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up("Shift");
  await page.locator(".table-range-bar").getByRole("button", { name: "Merge" }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return (layout.spans ?? []).length;
    })
    .toBe(1);
  await page.keyboard.press("Meta+z");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.spans;
    })
    .toBeUndefined();
});

test("the block size switch freezes and releases every axis", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-block-size");
  await appendAxis(page, "row");
  const first = await cellPoint(page, frameId, 1, 0);
  const second = await cellPoint(page, frameId, 1, 1);
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up("Shift");
  await page.locator(".table-range-bar").getByRole("button", { name: "Merge" }).click();

  const merged = await cellPoint(page, frameId, 1, 0);
  await page.mouse.click(merged.x, merged.y);
  const group = panel.locator(".section-group").filter({ hasText: "Block size" });
  const box = group.getByRole("checkbox");
  await expect(box).toBeVisible();
  await box.click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return [typeof layout.columns![0]!.size, typeof layout.columns![1]!.size];
    })
    .toEqual(["number", "number"]);
  await box.click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return [layout.columns![0]!.size, layout.columns![1]!.size];
    })
    .toEqual([undefined, undefined]);
});


test("the section title edits in place and the badge switches the view", async ({ page }) => {
  const { frameId } = await openTable(page, "table-title");
  const title = page.getByRole("button", { name: "Rename section" });
  await expect(title).toContainText("Section");
  await title.focus();
  await page.keyboard.press("F2");
  const input = page.locator(".section-title-input");
  await expect(input).toBeVisible();
  await input.pressSequentially("Этапы");
  await expect(input).toHaveValue("Этапы");
  for (let n = 0; n < 4; n++) await input.press("ArrowLeft");
  await input.pressSequentially("X");
  await expect(input).toHaveValue("ЭXтапы");
  await input.press("Backspace");
  await expect(input).toHaveValue("Этапы");
  await input.press("Enter");
  await expect
    .poll(async () => (await widgets(page)).find((widget) => widget.id === frameId)!.text)
    .toBe("Этапы");
  await expect(page.getByRole("button", { name: "Rename section" })).toContainText("Этапы");

  await page.getByRole("button", { name: "Section view: Table" }).click();
  await page
    .getByRole("menu", { name: "Section view" })
    .getByRole("menuitemcheckbox", { name: "Section", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.active;
    })
    .toBe(false);
});

test("removing a table asks in the panel and keeps the objects", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-remove");
  await panel.getByRole("button", { name: "Remove table", exact: true }).click();
  const dialog = page.getByRole("alertdialog").filter({ hasText: "Remove the table?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.active;
    })
    .not.toBe(false);

  // The view switch in the panel asks too, instead of removing on the spot (ADR-218).
  await panel.getByRole("radio", { name: "Free", exact: true }).click();
  await expect(page.getByRole("alertdialog").filter({ hasText: "Remove the table?" })).toBeVisible();
  await page
    .getByRole("alertdialog")
    .filter({ hasText: "Remove the table?" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.active;
    })
    .not.toBe(false);

  await panel.getByRole("button", { name: "Remove table", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .filter({ hasText: "Remove the table?" })
    .getByRole("button", { name: "Remove table", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.active;
    })
    .toBe(false);
});

test("turning a section with material into a table asks how to lay it out", async ({ page }) => {
  const account = await register(page, "table-layout-dialog");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Section",
  });
  const first = await seedNote(page, account.boardId, { x: -100, y: 0 }, undefined, "One", frameId);
  const second = await seedNote(page, account.boardId, { x: 100, y: 0 }, undefined, "Two", frameId);
  const third = await seedNote(page, account.boardId, { x: 300, y: 0 }, undefined, "Three", frameId);

  await openBoard(page, account.slug);
  await selectSeededFrame(page, frameId);
  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await panel.getByRole("radio", { name: "Table", exact: true }).click();

  const dialog = page.locator(".section-layout-card");
  await expect(dialog).toBeVisible();
  await expect(page.locator(".section-layout-preview")).toBeVisible();
  await dialog.getByText("Lay out by current position", { exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();

  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.columns?.length;
    })
    .toBe(2);
  const cells = await Promise.all(
    [first, second, third].map(async (id) =>
      (await widgets(page)).find((widget) => widget.id === id)?.cell?.columnId,
    ),
  );
  const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
  expect(cells).toEqual([
    layout.columns![0]!.id,
    layout.columns![0]!.id,
    layout.columns![1]!.id,
  ]);
});

test("cancelling the layout dialog leaves the section free", async ({ page }) => {
  const account = await register(page, "table-layout-cancel");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Section",
  });
  await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "One", frameId);
  await openBoard(page, account.slug);
  await selectSeededFrame(page, frameId);
  await ensureProperties(page);
  await page
    .locator(".section-panel")
    .getByRole("radio", { name: "Table", exact: true })
    .click();
  const dialog = page.locator(".section-layout-card");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    (await widgets(page)).find((widget) => widget.id === frameId)!.layout,
  ).toBeNull();
});


test("borders and padding are edited in the table appearance group", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-borders");
  await openFold(page, "Table appearance");
  await panel.getByRole("button", { name: /Borders/, exact: false }).click();
  await panel.getByRole("radio", { name: "2 px", exact: true }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.appearance?.borders?.table;
    })
    .toMatchObject({ width: 2, style: "solid" });

  await panel.getByRole("button", { name: /Cell padding/, exact: false }).click();
  await panel.getByRole("radio", { name: "Large", exact: true }).click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.appearance?.paddings?.table;
    })
    .toBe(32);
});

test("header text size, weight, italic, colour and alignment are table-level", async ({
  page,
}) => {
  const { frameId, panel } = await openTable(page, "table-header-text");
  await openFold(page, "Table appearance");
  const group = panel.locator(".section-header-text");
  const size = group.getByRole("spinbutton", { name: "Size", exact: true });
  await size.fill("20");
  await size.press("Enter");
  await group.getByRole("radio", { name: "Bold", exact: true }).click();
  await group.getByRole("checkbox", { name: "Italic", exact: true }).check();
  await group.getByRole("radio", { name: "Center", exact: true }).click();
  await group
    .getByRole("radiogroup", { name: "Text colour", exact: true })
    .getByRole("radio")
    .first()
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.appearance?.headerText;
    })
    .toMatchObject({ size: 20, weight: "bold", italic: true, align: "center" });
  expect(
    (await widgets(page)).find((widget) => widget.id === frameId)!.layout!.appearance!.headerText!
      .color,
  ).toBeTruthy();
});

test("a multiline axis name edits in the panel", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-panel-multiline");
  const header = page.getByRole("button", { name: "Columns: Column 1" });
  if ((await header.getAttribute("aria-pressed")) !== "true") await header.click();
  const field = panel.getByLabel("Axis name");
  await field.fill("First");
  await field.press("Shift+Enter");
  await field.type("second");
  await field.press("Enter");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns![0]!.title;
    })
    .toBe("First\nsecond");
  await expect(panel.getByText("2 lines", { exact: true })).toBeVisible();
});

test("header lines, vertical rows and manual header size", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-header-lines");
  await makeRoomForTableEdges(page);
  const header = page.getByRole("button", { name: "Columns: Column 1" });
  await header.focus();
  await page.keyboard.press("F2");
  const editor = page.locator(".table-header-editor");
  await expect(editor).toBeVisible();
  await editor.fill("First");
  await editor.press("Shift+Enter");
  await editor.type("second");
  await editor.press("Enter");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns![0]!.title;
    })
    .toBe("First\nsecond");

  await panel.getByLabel("Header height").fill("160");
  await panel.getByLabel("Header height").press("Enter");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.headerHeight;
    })
    .toBe(160);

  const rowHeader = page.getByRole("button", { name: "Rows: Row 1" });
  if ((await rowHeader.getAttribute("aria-pressed")) !== "true") await rowHeader.click();
  await panel.getByRole("checkbox", { name: "Vertical header", exact: true }).check();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.rows![0]!.vertical;
    })
    .toBe(true);

  await panel.getByLabel("Header width").fill("200");
  await panel.getByLabel("Header width").press("Enter");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.headerWidth;
    })
    .toBe(200);
});

test("duplicates a column from the header menu", async ({ page }) => {
  const { frameId } = await openTable(page, "table-duplicate-header");
  const header = page.getByRole("button", { name: "Columns: Column 1" });
  if ((await header.getAttribute("aria-pressed")) !== "true") await header.click();
  await header.click();
  await page
    .getByRole("menu", { name: "Column “Column 1”", exact: true })
    .getByRole("menuitem", { name: "More", exact: true })
    .click();
  await page
    .getByRole("menu", { name: "More", exact: true })
    .getByRole("menuitem", { name: "Duplicate column", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns?.length;
    })
    .toBe(3);
});

test("a locked table disables the title and the view badge", async ({ page }) => {
  const { panel, frameId } = await openTable(page, "table-locked");
  await page.keyboard.press("Meta+Shift+l");
  await expect
    .poll(() => page.locator(".badge-lock").count())
    .toBeGreaterThan(0);
  const badge = page.getByRole("button", { name: "Section view: Table" });
  await expect(badge).toBeDisabled();
  // The label is a canvas handle now (ADR-267): double-clicking it must not open a
  // field on a locked section, whichever layer receives the press.
  const frame = (await widgets(page)).find((widget) => widget.id === frameId)!;
  const label = await screenPoint(page, {
    x: frame.x - frame.width / 2 + 20,
    y: frame.y - frame.height / 2 - 10,
  });
  await page.mouse.dblclick(label.x, label.y);
  await expect(page.locator(".section-title-input")).toHaveCount(0);
  // Read-only is a value, not a disabled form (ADR-219).
  await expect(panel.locator(".table-header-group .section-readonly")).toContainText("Header height: Auto");
  await expect(panel.getByRole("spinbutton", { name: "Header height" })).toHaveCount(0);
});

test("the block size switch is one undo step", async ({ page }) => {
  const { frameId, panel } = await openTable(page, "table-block-undo");
  await appendAxis(page, "row");
  const first = await cellPoint(page, frameId, 1, 0);
  const second = await cellPoint(page, frameId, 1, 1);
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up("Shift");
  await page.locator(".table-range-bar").getByRole("button", { name: "Merge" }).click();
  const merged = await cellPoint(page, frameId, 1, 0);
  await page.mouse.click(merged.x, merged.y);
  const box = panel
    .locator(".section-group")
    .filter({ hasText: "Block size" })
    .getByRole("checkbox");
  await box.click();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return typeof layout.columns![0]!.size;
    })
    .toBe("number");
  await page.locator(".canvas-wrap").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Meta+z");
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout!;
      return layout.columns![0]!.size;
    })
    .toBeUndefined();
});

test("the context menu switches the view and reports it", async ({ page }) => {
  const { frameId } = await openTable(page, "table-context-view");
  const empty = await cellPoint(page, frameId, 0, 1);
  await page.mouse.click(empty.x, empty.y, { button: "right" });
  // The section's own rows sit in «Section ›» (T322 C).
  await page.getByRole("menu").getByRole("menuitem", { name: "Section", exact: true }).click();
  await page.getByRole("menuitem", { name: "Show as section", exact: true }).click();
  await expect(page.getByText("Table removed, cells kept", { exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const layout = (await widgets(page)).find((widget) => widget.id === frameId)!.layout;
      return layout?.active;
    })
    .toBe(false);
});


test("the header corner sizes the band and the strip, and the grip resets both", async ({
  page,
}) => {
  const { frameId } = await openTable(page, "table-band-corner");
  await makeRoomForTableEdges(page);
  const layout = () =>
    widgets(page).then((all) => all.find((widget) => widget.id === frameId)!.layout as {
      headerHeight?: number;
      headerWidth?: number;
    });

  const height = page.getByRole("separator", { name: "Header height", exact: true });
  const heightBox = (await height.boundingBox())!;
  await page.mouse.move(heightBox.x + heightBox.width / 2, heightBox.y + heightBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    heightBox.x + heightBox.width / 2,
    heightBox.y + heightBox.height / 2 + 60,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect.poll(async () => (await layout()).headerHeight).toBeGreaterThan(40);

  const width = page.getByRole("separator", { name: "Header width", exact: true });
  const widthBox = (await width.boundingBox())!;
  await page.mouse.move(widthBox.x + widthBox.width / 2, widthBox.y + widthBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(widthBox.x + widthBox.width / 2 + 40, widthBox.y + widthBox.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await expect.poll(async () => (await layout()).headerWidth).toBeGreaterThan(128);

  await page.locator(".table-band-grip").dblclick();
  await expect
    .poll(async () => {
      const next = await layout();
      return [next.headerHeight, next.headerWidth];
    })
    .toEqual([undefined, undefined]);
});

test("the header size field scrubs by its label and steps with the keyboard", async ({
  page,
}) => {
  const { frameId, panel } = await openTable(page, "table-header-scrub");
  const height = () =>
    widgets(page).then(
      (all) =>
        (all.find((widget) => widget.id === frameId)!.layout as { headerHeight?: number })
          .headerHeight,
    );
  const label = panel.locator(".rm-number-label").filter({ hasText: "Header height" });
  await label.scrollIntoViewIfNeeded();
  const box = (await label.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(height).toBeGreaterThan(40);
  const scrubbed = (await height())!;
  await panel.getByLabel("Header height").press("ArrowUp");
  await expect.poll(height).toBeGreaterThan(scrubbed);
});

test("a tour records a stable table cell and previews it without changing the deck", async ({page}) => {
  const {account, frameId} = await openTable(page,"table-tour");
  const table = (await widgets(page)).find(w=>w.id===frameId)!.layout!;
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  await page.locator(".tool-rail-deck").click();
  await button("Tours").click();
  await button("New tour").click();
  await page.getByLabel("Tour title",{exact:true}).fill("Team responsibilities");
  await button("Add table cell").click();
  await button("Preview").click();
  await expect(page.locator(".rm-tour-focus")).toBeVisible();
  await button("Close tour").click();
  await button("Save tour").click();
  await expect(button("Play Team responsibilities")).toBeVisible();
  const result = await page.request.get("/api/boards/"+account.boardId+"/tours");
  const [route] = (await result.json()).tours;
  expect(route.byId[route.order[0]].target).toEqual({kind:"cell",frameId,
    rowId:table.rows![0]!.id,columnId:table.columns![0]!.id});
});
