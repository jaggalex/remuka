import AxeBuilder from "@axe-core/playwright";
import { 
expect, test, type Page } from "@playwright/test";
import {
  ensureProperties,
  addSticky,
  applyDefaultTableLayout,
  freshBoard,
  goAllRooms,
  openAccount,
  openBoard,
  openBoardMenu,
  openFacilitation,
  openFold,
  openPeople,
  register,
  seedNote,
  seedObject,
  seedStableNote,
  selectKanbanCard,
  waitForBoardEditor,
  zoomInTo,
} from "./helpers";

/**
 * Accessibility is a gate, not a report (roadmap Q2.2).
 *
 * Only serious and critical findings fail the run: the product has known cosmetic
 * issues, but a control without a name or a contrast failure that hides text is a defect.
 * `include` narrows the scan to a modal surface: the board behind an aria-modal dialog is
 * inert, and its own findings belong to the board scenario.
 */
async function expectNoSerious(page: Page, screen: string, include?: string) {
  const builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]);
  if (include) builder.include(include);
  const results = await builder.analyze();
  const serious = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(
    serious.map(
      (violation) =>
        `${violation.id}: ${violation.help} (${violation.nodes.length}) — ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
    ),
    `${screen} has serious accessibility violations`,
  ).toEqual([]);
}

test("the board has no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-board");
  await expectNoSerious(page, "board");
});

test("the counter on the object has no serious accessibility violations", async ({ page }) => {
  const account = await freshBoard(page, "a11y-vote");
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);
  const chip = page.locator(".vote-chip").first();
  await expect(chip).toBeVisible({ timeout: 10_000 });
  // The compact counter of a fitted view is scanned too (ADR-235), then the full one with
  // both controls of the "my vote" shape: the one that takes a vote back and the one that
  // is off with a reason.
  await expect(chip).toHaveClass(/compact/);
  await expectNoSerious(page, "compact vote counter", ".vote-chip");
  await zoomInTo(page, 1);
  await expect(chip).not.toHaveClass(/compact/);
  await chip.getByRole("button", { name: /Vote for/ }).click();
  await expect(chip).toHaveClass(/mine/);
  await expect(chip.locator(".vote-chip-caption")).toHaveText("· yours");
  // Narrowed to the counter on purpose: a selected note also shows the old inspector,
  // whose unlabelled colour `<select>` is a known gap of that surface (spec §9, п.49),
  // not of this one.
  await expectNoSerious(page, "vote counter", ".vote-chip");
});

test("the four header menus have no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-menus");

  // Each surface is scanned while open: a menu is a role tree of its own.
  await openBoardMenu(page);
  await expectNoSerious(page, "board menu");
  await page.keyboard.press("Escape");

  await openFacilitation(page);
  await expectNoSerious(page, "facilitation menu");
  await page.keyboard.press("Escape");

  await openPeople(page);
  await expectNoSerious(page, "people menu");
  await page.keyboard.press("Escape");

  await openBoardMenu(page, "more");
  await page.getByRole("menuitem", { name: "Templates…" }).click();
  await expectNoSerious(page, "templates popover");
  await page.keyboard.press("Escape");

  await openAccount(page);
  await expectNoSerious(page, "account menu");
});

test("the command search has no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-command-search");

  await page.keyboard.press("Meta+k");
  await expect(page.getByRole("dialog", { name: "Command search" })).toBeVisible();
  await expectNoSerious(page, "command search", ".rm-command");

  await page.getByRole("combobox").fill("export");
  await expect(page.getByRole("option").first()).toContainText("Export…");
  await expectNoSerious(page, "command search results", ".rm-command");
});

test("the canvas context menu has no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-context-menu");
  await seedStableNote(page, { id: "a11y-menu-note", x: 0, y: 0, text: "Note" });
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
  // The note is 160 × 180 at the origin: its centre is at (80, 90) in board units.
  const point = await page.evaluate(() => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (80 - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (90 - probe.camera.y) * probe.camera.zoom,
    };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "Sticky note" });
  await expect(menu).toBeVisible();
  await expectNoSerious(page, "object context menu");
  await menu.getByRole("menuitem", { name: "Colour" }).click();
  const grid = page.getByRole("menu", { name: "Colour" });
  await expect(grid).toBeVisible();
  await expectNoSerious(page, "colour grid");
  await page.keyboard.press("Escape");
  await expect(grid).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("dialogs have no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-dialogs");

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await expect(page.locator(".export-dialog")).toBeVisible();
  await expectNoSerious(page, "export dialog");
  await page.getByRole("dialog", { name: "Take a copy" }).getByRole("button", { name: "Close", exact: true }).first().click();

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  const vote = page.getByRole("dialog", { name: "Voting session" });
  await expect(vote).toBeVisible();
  await expectNoSerious(page, "vote dialog");
  await vote.getByRole("button", { name: "Close" }).click();

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await expect(page.locator(".timer-dialog")).toBeVisible();
  await expectNoSerious(page, "timer dialog");
});

test("the colour window has no serious accessibility violations", async ({ page }) => {
  await freshBoard(page, "a11y-colour");
  const id = await addSticky(page);
  // Escape in the editor drops the selection; click the note to bring its bar back.
  const point = await page.evaluate((widgetId) => {
    const probe = window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ id: string; x: number; y: number }>;
      };
    };
    const widget = probe.__remo.widgets.find((entry) => entry.id === widgetId)!;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (widget.x - probe.__remo.camera.x) * probe.__remo.camera.zoom,
      y: rect.top + rect.height / 2 + (widget.y - probe.__remo.camera.y) * probe.__remo.camera.zoom,
    };
  }, id);
  await page.mouse.click(point.x, point.y);
  await page.getByRole("button", { name: /^Sheet colour: / }).click();
  await expect(page.getByRole("dialog", { name: "Sheet colour" })).toBeVisible();
  await expectNoSerious(page, "colour window", ".rm-popover");
});

test("the named voters of an open session have no serious violations", async ({ page }) => {
  const account = await freshBoard(page, "a11y-vote-open", { user: "Alice" });
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 2, minutes: 10, anonymous: false },
  });
  const sessionId = (await created.json()).session.id as string;
  await page.request.post(`/api/vote-sessions/${sessionId}/votes`, { data: { objectId } });
  await page.request.post(`/api/vote-sessions/${sessionId}/end`);

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  const vote = page.getByRole("dialog", { name: "Voting session" });
  // ADR-126: the row is a button with aria-expanded, and the panel it opens is labelled.
  const row = vote.getByRole("button", { name: /Who voted/ });
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(vote.locator(".vote-voters")).toContainText("Alice");
  await expectNoSerious(page, "open vote results", ".facilitation-panel");
});


test("a section table has no serious accessibility violations", async ({ page }) => {
  const account = await register(page, "a11y-table");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Section",
  });
  await seedNote(page, account.boardId, { x: 0, y: 0 }, undefined, "Inside", frameId);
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
  await ensureProperties(page);
  await openFold(page, "More settings");
  await page.locator(".section-panel").getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  await expect(page.locator(".table-mirror table")).toHaveCount(1);
  await expectNoSerious(page, "section panel", ".section-panel");
  await expectNoSerious(page, "table mirror", ".table-mirror");
});

/**
 * A modal dialog is the @remo/ui Dialog (UX-DIALOG-01): focus moves in, Tab stays in,
 * Escape closes, focus returns to what opened it. Hand-made dialogs declared
 * `aria-modal` without doing any of this, so a keyboard user stayed on the canvas.
 */
test("modal dialogs keep the keyboard inside and return focus", async ({ page }) => {
  await freshBoard(page, "a11y-dialog-keys");
  const cases: Array<{ name: string; open: () => Promise<void>; opener: () => ReturnType<Page["locator"]> }> = [
    {
      name: "Take a copy",
      open: async () => {
        await openBoardMenu(page);
        await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
      },
      opener: () => page.getByRole("button", { name: /^Room menu:/ }),
    },
    {
      name: "My canvas settings",
      open: async () => {
        await openBoardMenu(page, "more");
        await page.getByRole("menuitem", { name: "My canvas settings" }).click();
      },
      opener: () => page.getByRole("button", { name: /^Room menu:/ }),
    },
    {
      name: "Invite to the room",
      open: () => page.getByRole("button", { name: "Invite", exact: true }).click(),
      opener: () => page.getByRole("button", { name: "Invite", exact: true }),
    },
  ];
  for (const { name, open, opener } of cases) {
    await open();
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
    await expect.poll(inside, { message: `${name}: focus moves into the dialog` }).toBe(true);
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press("Tab");
      expect(await inside(), `${name}: Tab stays inside (step ${step + 1})`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener(), `${name}: focus returns to the opener`).toBeFocused();
  }
});

test("the text format bar and the block editor are named for assistive technology", async ({
  page,
}) => {
  await freshBoard(page, "a11y-text-format", { template: "empty" });
  await page.getByRole("button", { name: "Sticky note", exact: true }).click();
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeFocused();

  // A checklist and a heading, so both halves of §9 are on screen at once.
  await page.keyboard.type("[ ] молоко");
  await page.keyboard.press("Enter");
  await page.keyboard.type("хлеб");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("# Заголовок");

  const check = editor.locator('div[data-block="check"]').first();
  await expect(check).toHaveAttribute("role", "checkbox");
  await expect(check).toHaveAttribute("aria-checked", "false");
  const heading = editor.locator('div[data-block="h1"]');
  await expect(heading).toHaveAttribute("role", "heading");
  await expect(heading).toHaveAttribute("aria-level", "1");
  await expect(heading).toHaveAttribute("aria-current", "true");

  // T8: six controls in the bar — marks, two lists, the link — and the rest behind «⋯».
  const bar = page.getByRole("toolbar", { name: "Object properties" });
  for (const name of [
    /^Bold/,
    /^Italic/,
    /^Strikethrough/,
    /^Bulleted list/,
    /^Checklist/,
    /^Link/,
  ]) {
    await expect(bar.getByRole("button", { name })).toBeVisible();
  }

  // Both surfaces are scanned while the editor is open; moving focus to the bar
  // closes the editor by design, so the scan comes first.
  await expectNoSerious(page, "text format bar", ".sticky-bar");
  await expectNoSerious(page, "block editor", ".inline-editor");

  // The rarer formats live in the one properties panel, not in a second toolbar.
  await bar.getByRole("button", { name: "More actions" }).click();
  await page.locator("aside.inspector details.properties-more > summary").click();
  const panel = page.locator("aside.inspector");
  for (const name of [
    /^Underline/,
    /^Heading 1/,
    /^Heading 2/,
    /^Numbered list/,
    /^Inline code/,
    /^Clear formatting/,
  ]) {
    await expect(panel.getByRole("button", { name })).toBeVisible();
  }
});

test("a tooltip waits, stays under the pointer and closes on Escape (WCAG 1.4.13)", async ({ page }) => {
  await freshBoard(page, "a11y-tooltip");
  const tool = page.getByRole("button", { name: "Text", exact: true });
  const tip = page.getByRole("tooltip").filter({ hasText: /^Text/ });
  const box = (await tool.boundingBox())!;

  // Hover: nothing at once, the tip after the delay (ADR-231: 500 ms).
  const start = Date.now();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tip).toBeHidden();
  await expect(tip).toBeVisible();
  expect(Date.now() - start).toBeGreaterThanOrEqual(400);

  // Hoverable: crossing the gap onto the tip keeps it open.
  const tipBox = (await tip.boundingBox())!;
  await page.mouse.move(box.x + box.width + 2, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2, { steps: 4 });
  await page.waitForTimeout(200);
  await expect(tip).toBeVisible();

  // Dismissible without moving the pointer, and the tip lets clicks through.
  expect(await tip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();

  // Leaving closes it; coming back opens it again.
  await page.mouse.move(box.x + 400, box.y + 200);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tip).toBeVisible();
  await page.mouse.move(box.x + 400, box.y + 200);
  await expect(tip).toBeHidden();

  // Keyboard focus shows it at once, and Escape hides it with focus kept.
  // A key press first, so the browser treats the focus as keyboard focus (:focus-visible).
  await page.keyboard.press("Shift");
  await tool.focus();
  await expect(tool).toBeFocused();
  await expect(tip).toBeVisible({ timeout: 300 });
  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
  await expect(tool).toBeFocused();
});

test("header and zoom icons are named in their tooltips (ADR-232, ADR-266)", async ({ page }) => {
  await freshBoard(page, "a11y-header-icons");
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });

  // Icon-only controls keep a name: the mark, the account face
  // and the zoom's Fit. Named buttons ("Run", "Invite", "Agent") carry their word.
  const mark = page.locator(".topbar").getByRole("link", { name: "All rooms", exact: true });
  const account = page.getByRole("button", { name: /^Account and interface/ });
  const fit = page.getByRole("button", { name: "Fit", exact: true });
  for (const control of [mark, fit]) {
    await expect(control).toBeVisible();
    await expect(control).not.toContainText(/\w/);
  }
  await expect(account).toBeVisible();
  await expect(account).toHaveAttribute("aria-label", /^Account and interface/);

  // Hover shows the name; focus shows it at once.
  await fit.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: /selection/ })).toBeVisible();
  await page.keyboard.press("Shift");
  await fit.focus();
  await expect(
    page.getByRole("tooltip").filter({ hasText: /selection/ }),
  ).toBeVisible({ timeout: 300 });
  await expect(mark).toHaveAttribute("aria-label", "All rooms");

  // Saved is silence: the protocol attribute is there, the indicator is not.
  await expect(page.locator(".save-state")).toBeHidden();
});

test("selection actions are one row of named icons, the rest behind More actions (ADR-237)", async ({ page }) => {
  await freshBoard(page, "a11y-selection-actions");
  await selectKanbanCard(page);
  await openFold(page, "More settings");
  const inspector = page.locator("aside.inspector");
  const actions = inspector.getByRole("group", { name: "Selection actions" });
  for (const name of ["Copy", "Copy link", "Cut", "Duplicate", "Delete", "More actions"]) {
    await expect(actions.getByRole("button", { name, exact: true })).toBeVisible();
  }
  // One row that fits: the last icon ends inside the panel's content box.
  const fit = await inspector.evaluate((panel) => {
    const style = getComputedStyle(panel);
    const right = panel.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    const buttons = [...panel.querySelectorAll<HTMLElement>(".selection-row button")];
    const tops = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    return { past: Math.round(buttons.at(-1)!.getBoundingClientRect().right - right), rows: tops.size };
  });
  expect(fit.past).toBeLessThanOrEqual(0);
  expect(fit.rows).toBe(1);

  const more = inspector.getByRole("button", { name: "More actions", exact: true });
  await more.click();
  const menu = page.getByRole("menu", { name: "More actions" });
  for (const name of [/^Edit text/, /^Connect/, /^Nudge/, /^Info/, /^Clear selection/]) {
    await expect(menu.getByRole("menuitem", { name })).toBeVisible();
  }
  // Focus lands on the first item that can be used.
  await expect(menu.locator('[role="menuitem"]:not([aria-disabled="true"])').first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  await more.click();
  await menu.getByRole("menuitem", { name: "Clear selection" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds.length))
    .toBe(0);
});

/**
 * The screens of the character wave (T10): registration, the team home, the empty room
 * and the invite dialog (ADR-265 stage 3, ADR-286).
 *
 * The registration page is scanned in the ordinary installation (`none`): it has no
 * consent boxes here, and a zone with documents adds the same @remo/ui checkboxes the
 * legal scenarios already cover. The home is scanned after a real sign-in; the empty room
 * and the invite dialog are the two surfaces a new person meets first.
 */
test("the character screens have no serious accessibility violations", async ({ page }) => {
  await page.goto("/?signup=1&lang=en");
  await expect(page.locator(".signup-screen")).toBeVisible();
  await expectNoSerious(page, "sign-up screen");

  const account = await freshBoard(page, "a11y-character", { template: "empty" });
  await expect(page.locator(".empty-board")).toBeVisible();
  await expectNoSerious(page, "empty room", ".empty-board");

  await goAllRooms(page);
  await expect(page.locator(".home-tile").first()).toBeVisible();
  // The page rises for 450 ms (ADR-265 §4.2); scanning a mid-animation frame would read
  // the entrance fade as low contrast, not the settled screen a person uses.
  await expect(page.locator(".home-hero")).toHaveCSS("opacity", "1");
  await expectNoSerious(page, "team home");

  await openBoard(page, account.slug);
  await waitForBoardEditor(page);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Invite to the room" });
  await expect(dialog).toBeVisible();
  await expectNoSerious(page, "invite dialog");
});

test("Tab goes from the restore disclosure to the foot and wraps there", async ({ page }) => {
  await freshBoard(page, "a11y-disclosure-trap");
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  const dialog = page.getByRole("dialog", { name: "Take a copy" });
  const summary = dialog.locator(".export-import summary");
  const action = dialog.locator(".export-import button").first();
  const first = dialog.locator(".rm-dialog-head :is(button:not([disabled]), a[href])").first();
  // The foot follows the form (ADR-366 §7): a closed disclosure lends it no hidden stop.
  const cancel = dialog.locator(".rm-dialog-foot").getByRole("button", { name: "Cancel", exact: true });
  const last = dialog.locator(".rm-dialog-foot button").last();
  await expect(action).toBeHidden();
  await summary.focus();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await last.focus();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(action).toBeVisible();
  await action.focus();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(action).toBeFocused();
});
