import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  addSticky,
  agentBoard,
  createShape,
  applyDefaultTableLayout,
  ensureProperties,
  freshBoard,
  goAllRooms,
  openAccount,
  openAgentMenu,
  openBoard,
  openBoardMenu,
  openFacilitation,
  openFold,
  openPeople,
  register,
  savedAfterEdit,
  seedConnector,
  seedNote,
  seedObject,
  seedStableNote,
  selectKanbanCard,
  setAccountTheme,
  settleCamera,
  waitForBoardEditor,
  watchSave,
} from "./helpers";
import { surfaceViolations } from "./invariants";

/**
 * Visual evidence and screen contracts (roadmap Q2.1).
 *
 * PNGs in `spec/baselines/` are compared in the Linux browser (`pnpm e2e:visual`,
 * ADR-222) and regenerated on purpose with `pnpm baselines`. On any other browser the
 * comparison is skipped, because a diff there means "another platform" (ADR-091); the
 * invariants below run everywhere: connector pixels are sampled where the routing must
 * differ, and every dialog must fit the viewport without horizontal overflow.
 */
const linuxBrowser = Boolean(process.env.REMO_BROWSER_WS);
/**
 * Same binary, software rendering: repeated runs are pixel-identical. A ratio was too
 * loose — 0.2 % of the timer dialog is ~400 px, more than its digits moving by 4 px.
 * Twenty pixels leave room for a stray antialiased edge and nothing larger.
 */
const MAX_DIFF_PIXELS = 20;
/**
 * Per-pixel colour threshold (ADR-238). Playwright ignores a difference up to about
 * 264 × threshold grey levels: 0.03 ≈ 8 levels, four times the measured run-to-run noise
 * (2 levels) and well under a faint real change such as the M12 grid (31 levels). The
 * default 0.2 (≈ 52 levels) let that grid pass unseen.
 */
const PIXEL_THRESHOLD = 0.03;

async function capture(
  page: Page,
  target: ReturnType<Page["locator"]>,
  name: string,
  mask: ReturnType<Page["locator"]>[] = [],
  maskAvatar = true,
) {
  if (!linuxBrowser) return;
  // Every scenario registers a fresh account, and the avatar's colour follows the account.
  // An overlay capture turns the mask into a pink rectangle showing through the scrim, so
  // it can opt out; its account has a fixed name and therefore a stable avatar.
  const avatar = page.locator(".account-button");
  // The people group shows the same browser-local presence colour as the avatar, so it
  // is masked with it: a fresh context picks a new colour every run (ADR-078).
  const people = page.locator(".people-trigger");
  const peopleFaces = page.locator(".people-list .rm-avatar");
  // A pixel mismatch still fails the test. Continue to independent checks such as
  // the exported PNG, dark theme, and editing gestures later in the same scenario.
  await expect.soft(target).toHaveScreenshot(`${name}.png`, {
    maxDiffPixels: MAX_DIFF_PIXELS,
    threshold: PIXEL_THRESHOLD,
    mask: [...(maskAvatar ? [avatar, people, peopleFaces] : []), ...mask],
  });
}

/** A region of the page rather than an element: a row of the canvas, the bottom edge. */
async function captureClip(page: Page,
  name: string,
  clip: { x: number; y: number; width: number; height: number },
  mask: ReturnType<Page["locator"]>[] = [],
) {
  if (!linuxBrowser) return;
  await expect.soft(page).toHaveScreenshot(`${name}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: PIXEL_THRESHOLD, clip, mask });
}

/** Calm animations: no cursor spring, no breathing over an agent plan (ADR-265 §4.2). */
async function calmMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.documentElement.dataset.motion = "calm";
  });
  // One more frame paints the still picture; until then the overlay holds the old alpha.
  await page.waitForTimeout(350);
}

async function loudMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
  });
}

/** A real PNG, drawn in the page: the upload checks signatures, not extensions. */
async function makePng(page: Page, width = 900, height = 600): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ({ width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#3366cc";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(20, 20, 120, 120);
      ctx.fillStyle = "#f0c040";
      ctx.fillRect(width - 160, height - 160, 100, 100);
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((value) => resolve(value!), "image/png"),
      );
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { width, height },
  );
  return Buffer.from(bytes);
}

/** The theme is a browser preference; the captures need both without a reload. */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate((value) => {
    window.localStorage.setItem("remo.theme", value);
    document.documentElement.dataset.theme = value;
  }, theme);
}

/** A picture through the rail, as a person adds it (`spec/images.md` §9.1). */
async function uploadImage(page: Page, png: Buffer, name = "diagram.png"): Promise<void> {
  const rail = page.getByRole("toolbar", { name: "Tools" });
  const chooser = page.waitForEvent("filechooser");
  await rail.getByRole("button", { name: "Image", exact: true }).click();
  await (await chooser).setFiles([{ name, mimeType: "image/png", buffer: png }]);
}

function canvasPixels(page: Page) {
  return page.locator("[data-testid=connector-states] canvas").evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const ctx = canvas.getContext("2d")!;
    const { data, width } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const dark = (x: number, y: number) => {
      const index = (y * width + x) * 4;
      return data[index]! < 80 && data[index + 1]! < 80 && data[index + 2]! < 80;
    };
    const count = (fromX: number, toX: number, fromY: number, toY: number) => {
      let total = 0;
      for (let y = fromY; y < toY; y += 1) {
        for (let x = fromX; x < toX; x += 1) if (dark(x, y)) total += 1;
      }
      return total;
    };
    const signature = (fromY: number, toY: number) => {
      const cells: number[] = [];
      for (let row = 0; row < 5; row += 1) {
        for (let column = 0; column < 12; column += 1) {
          const x0 = 200 + column * 30;
          const y0 = fromY + row * ((toY - fromY) / 5);
          cells.push(count(x0, x0 + 30, y0, y0 + (toY - fromY) / 5));
        }
      }
      return cells.join(",");
    };
    return {
      // Between the notes, so the sticky text and borders are out of the sample.
      straight: count(300, 460, 84, 96),
      curved: count(300, 460, 350, 400),
      signatures: {
        straight: signature(60, 120),
        elbow: signature(180, 300),
        curved: signature(320, 430),
      },
      size: { width: canvas.width, height: canvas.height },
    };
  });
}

test("three connector routings paint differently", async ({ page }) => {
  await page.goto("/__ds?view=connectors&lang=en");
  await expect(page.locator("[data-testid=connector-states]")).toHaveAttribute("data-ready", "true");
  const canvas = page.locator("[data-testid=connector-states] canvas");
  await expect(canvas).toBeVisible();

  const pixels = await canvasPixels(page);
  await capture(page, page.locator("[data-testid=connector-states]"), "connectors");
  // The stage-1 debt named three baselines; each row is also its own file so a review
  // can look at one routing without hunting inside the overview.
  const box = await page.locator("[data-testid=connector-states] canvas").boundingBox();
  if (box) {
    for (const [name, top, height] of [
      ["straight", 30, 120],
      ["elbow", 160, 160],
      ["curved", 300, 155],
    ] as const) {
      await captureClip(page, `connector-${name}`, { x: box.x, y: box.y + top, width: box.width, height });
    }
  }
  console.log("connector pixels", pixels);

  expect(pixels.size).toEqual({ width: 760, height: 460 });
  // Every routing paints, the waypoint is on the line, and the three shapes are not the
  // same geometry rendered three times.
  expect(pixels.straight).toBeGreaterThan(100);
  expect(pixels.curved).toBeGreaterThan(100);
  expect(new Set(Object.values(pixels.signatures)).size).toBe(3);
});

test("a locked object carries the canvas lock badge", async ({ page }) => {
  await freshBoard(page, "lock-badge", { template: "empty" });
  // A fixed id: the note's tilt is a hash of its id (ADR-265 §3.2) and this picture is
  // compared byte for byte; the lock badge sits on the note's corner.
  const id = await seedStableNote(page, { id: "lock-badge-note", x: 0, y: 0, text: "Note" });
  await zoomInToReadable(page);
  const view = await canvasView(page);
  const point = clientPoint(view, { x: 0, y: 0 });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([id]);
  await page.keyboard.press("Meta+Shift+l");
  await expect(page.locator(".badge-lock")).toHaveCount(1);
  // The selection badge is a DOM plate over the note's corner; clear it so the
  // canvas mark, not the plate, is what the baseline records (ADR-193). Wait for the
  // plate to leave the DOM: a slow runner otherwise captured it mid-removal.
  await page.keyboard.press("Escape");
  await expect(page.locator(".selection-badge")).toHaveCount(0);
  // A single note makes the camera fit it at >400 %; step back to a normal zoom so
  // the 16 px mark is read against the object, not against a magnified canvas.
  for (let step = 0; step < 8; step += 1) {
    await page.getByRole("button", { name: "Zoom out" }).click();
  }
  await page.mouse.move(700, 500);
  // The hand spring settles the note back to its own tilt; the capture must not catch it
  // mid-settle (ADR-265 §4.2).
  await page.waitForTimeout(400);
  await capture(page, page.locator("body"), "lock-badge");
});

test("the board, export, timer and vote screens fit the viewport", async ({ page }) => {
  const account = await freshBoard(page, "visual");
  await addSticky(page);

  const overflow = async () =>
    page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      bodyWidth: document.body.scrollWidth,
      offenders: [...document.querySelectorAll("*")]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 8)
        .map((element) => ({
          tag: element.tagName,
          className: String((element as HTMLElement).className).slice(0, 60),
          right: Math.round(element.getBoundingClientRect().right),
        })),
    }));
  const fits = async () => {
    const metrics = await overflow();
    console.log("viewport", metrics);
    return metrics.scrollWidth <= metrics.innerWidth;
  };
  expect(await fits()).toBe(true);
  await capture(page, page.locator("body"), "board");

  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await expect(page.locator(".export-dialog")).toBeVisible();
  expect(await page.locator(".export-dialog .export-choice").count()).toBeGreaterThanOrEqual(5);
  expect(await fits()).toBe(true);
  const exportDialog = page.getByRole("dialog", { name: "Take a copy" });
  await capture(page, exportDialog, "export");
  // The header close of Dialog comes first; the footer has its own "Close".
  await exportDialog.getByRole("button", { name: "Cancel", exact: true }).first().click();

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await expect(page.locator(".timer-dialog")).toBeVisible();
  // Capture the running timer at its full preset regardless of browser or CI speed.
  await page.clock.setFixedTime(new Date());
  await page.getByRole("button", { name: "5 min", exact: true }).click();
  // The running countdown is a chip beside Run; the menu row stays one word
  // (ADR-266 amendment: states are not items).
  await expect(page.locator(".topbar .session-chip").first()).toContainText(/^\d{2}:\d{2}$/);
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await expect(page.locator(".timer-face")).toBeVisible();
  await capture(page, page.getByRole("dialog", { name: "Shared timer" }), "timer");
  await page.clock.setSystemTime(new Date());
  await page.getByRole("dialog", { name: "Shared timer" }).getByRole("button", { name: "Close", exact: true }).click();

  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ["obj-a", "obj-b"], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  const vote = page.getByRole("dialog", { name: "Voting session" });
  await expect(vote).toBeVisible();
  await expect(page.locator(".vote-list li")).toHaveCount(2);
  expect(await fits()).toBe(true);
  await capture(page, vote, "vote");
});

test("a card with fields is readable", async ({ page }) => {
  await freshBoard(page, "visual-card");
  // Fix the reader's date so the relative due-date sentence stays reproducible.
  await page.clock.setFixedTime(new Date("2026-11-26T12:00:00Z"));
  await ensureProperties(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    __remo: { selectedIds: string[] }
  }).__remo.selectedIds)).toEqual([]);
  // With nothing selected, the HUD fits both frames to the canvas beside the inspector.
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  const cardId = await selectKanbanCard(page);

  const fields = page.locator(".card-fields");
  await fields.locator("select").first().selectOption("in_progress");
  await fields.locator('input[type="date"]').first().fill("2026-10-30");
  await fields.locator('input[type="date"]').nth(1).fill("2026-10-31");
  // A tag on the card, drawn as a chip on its face (ADR-106).
  await openFold(page, "Tags");
  const tags = page.locator(".tags-panel");
  await tags.locator(".tag-add input").fill("Priority");
  await tags.locator(".tag-add button").click();
  await tags.locator(".tag-assign input[type=checkbox]").first().check();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });

  // The date fields fit the panel and show their whole date (E-16): a field neither
  // crosses the panel's content edge nor clips its own text under the calendar button.
  const dates = await page.locator("aside.inspector").evaluate((panel) => {
    const style = getComputedStyle(panel);
    const box = panel.getBoundingClientRect();
    const right = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    // A date input's text lives in its shadow parts, out of reach of scrollWidth: measure the
    // date as the browser shows it, in the input's own font, plus the 16 px picker button.
    const context = document.createElement("canvas").getContext("2d")!;
    return [...panel.querySelectorAll<HTMLInputElement>(".card-dates input")].map((input) => {
      context.font = getComputedStyle(input).font;
      const shown = new Date(`${input.value}T00:00`).toLocaleDateString("en-US", {
        month: "2-digit",
        day: "2-digit",
        year: "numeric",
      });
      return {
        past: Math.round(input.closest(".rm-input")!.getBoundingClientRect().right - right),
        clipped: Math.ceil(context.measureText(shown).width + 16 - input.clientWidth),
      };
    });
  });
  expect(dates.length).toBe(2);
  for (const date of dates) {
    expect(date.past, "a date field ends inside the panel").toBeLessThanOrEqual(0);
    expect(date.clipped, "a date field shows its whole date").toBeLessThanOrEqual(0);
  }

  await expect(page.locator(".card-record")).toContainText("Define the scope");
  await expect(page.locator(".card-record")).toContainText("The due date was 26 days ago.");
  await expect.poll(() => page.evaluate(() => {
    const { camera, selectedIds, layouts, widgets } = (window as unknown as { __remo: {
      camera: { x: number; zoom: number }; selectedIds: string[];
      layouts: { left: number; width: number; lanes: { title: string }[] }[];
      widgets: { type: string; x: number; width: number }[];
    } }).__remo;
    const board = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    const rail = document.querySelector(".tool-rail-panel")!.getBoundingClientRect();
    const projectX = (x: number) => board.left + board.width / 2 + (x - camera.x) * camera.zoom;
    const spans = [
      ...layouts.map(layout => [layout.left, layout.left + layout.width]),
      ...widgets.filter(widget => widget.type === "frame").map(frame => [frame.x - frame.width / 2, frame.x + frame.width / 2]),
    ];
    return { selectedIds, lanes: layouts.flatMap(layout => layout.lanes.map(lane => lane.title)),
      clear: spans.every(([left, right]) => projectX(left) > rail.right && projectX(right) < board.right) };
  })).toEqual({ selectedIds: [cardId], lanes: ["Product", "Platform"], clear: true });
  await capture(page, page.locator(".layer.board"), "card-fields");
  await fields.locator('input[type="date"]').nth(1).blur();
  await capture(page, fields, "card-fields-panel");
});

test("the properties panel describes one subject (ADR-236)", async ({ page }) => {
  await freshBoard(page, "visual-panel");
  await ensureProperties(page);
  const panel = page.locator("aside.inspector");

  // Nothing selected: the room, its counts and the card filter, and nothing else.
  await expect(panel.locator(".inspector-kicker")).toHaveText("Room");
  await expect(panel.locator(".counts li").first()).toBeVisible();
  await expect(panel.locator(".card-filter")).toBeVisible();
  await expect(panel.locator(".kanban-state, .inspector-tech, .scope")).toHaveCount(0);
  await capture(page, panel, "panel-room");

  // A selected kanban: its state, without the room's counts or filter.
  const url = new URL(page.url());
  const kanbanId = await page.evaluate(
    () =>
      (window as unknown as { __remo: { widgets: Array<{ id: string; type: string }> } }).__remo.widgets.find(
        (widget) => widget.type === "kanban",
      )!.id,
  );
  url.searchParams.set("select", kanbanId);
  await page.goto(url.toString());
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  if (!(await panel.isVisible())) await ensureProperties(page);
  await openFold(page, "More settings");
  await expect(panel.locator(".kanban-state")).toBeVisible();
  await expect(panel.locator(".counts, .card-filter")).toHaveCount(0);
  await capture(page, panel, "panel-kanban");
});

/**
 * The rail and the bottom edge (ADR-119, §10.4).
 *
 * The rail is a panel of its own, every enabled tool is one colour, and the bottom-centre
 * plate never shares its slot with the zoom controls. All of that is geometry and
 * computed style, so it holds without a byte comparison; the PNGs are for the review.
 */
test("the rail is one panel and the bottom edge stays clear", async ({ page }) => {
  const account = await freshBoard(page, "visual-rail");
  // A fixed id: the note's tilt is a hash of its id (ADR-265 §3.2), and this picture is
  // compared byte for byte. The note is a subject of the vote counters below; creation
  // itself has its own scenarios.
  const origin = await page.evaluate(
    () => (window as unknown as { __remo: { camera: { x: number; y: number } } }).__remo.camera,
  );
  const stickyId = await seedStableNote(page, {
    id: "visual-rail-note",
    x: origin.x - 200,
    y: origin.y - 150,
    text: "Note",
  });
  // ADR-268 rotates this copy by visit. The baseline depicts the first-visit action.
  await page.evaluate(() => localStorage.setItem("remuka.hints.canvas.doubleClickEdit", JSON.stringify({ done: 0, visits: 0 })));
  await page.reload();
  await expect(page.locator(".canvas-hint")).toContainText("Double-click to edit");

  const frame = () =>
    page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          right: Math.round(rect.right),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      };
      const touches = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
        Boolean(a && b && a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom);
      const hud = box(".canvas-hud");
      const hint = box(".canvas-hint");
      const rail = box(".tool-rail");
      const panel = document.querySelector(".tool-rail-panel");
      const colours = [...document.querySelectorAll(".tool-rail .rm-iconbtn")].map((icon) => ({
        disabled: (icon as HTMLButtonElement).disabled,
        // The resting selection tool is the one pressed control on the rail.
        selected: icon.getAttribute("aria-pressed") === "true",
        colour: getComputedStyle(icon).color,
        background: getComputedStyle(icon).backgroundColor,
      }));
      const hintElement = document.querySelector<HTMLElement>(".canvas-hint");
      return {
        hud,
        hint,
        rail,
        hudAndHint: touches(hud, hint),
        hintClipped: hintElement ? hintElement.scrollWidth > hintElement.clientWidth + 1 : false,
        hintWraps: hintElement ? getComputedStyle(hintElement).whiteSpace : null,
        panels: document.querySelectorAll(".tool-rail-panel").length,
        railBorder: panel ? getComputedStyle(panel).borderTopWidth : "",
        railRadius: panel ? getComputedStyle(panel).borderRadius : "",
        tools: colours
          .filter((entry) => !entry.disabled && !entry.selected)
          .map((entry) => entry.colour),
        selected: colours.filter((entry) => entry.selected).map((entry) => entry.colour),
        selectedBackground: colours
          .filter((entry) => entry.selected)
          .map((entry) => entry.background),
        toolBackground: colours
          .filter((entry) => !entry.disabled && !entry.selected)
          .map((entry) => entry.background),
        stops: colours.filter((entry) => entry.disabled).map((entry) => entry.colour),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

  for (const width of [1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const state = await frame();
    expect(state.scrollWidth, `no horizontal overflow at ${width}`).toBeLessThanOrEqual(
      state.innerWidth,
    );
    expect(state.hudAndHint, `the hint does not touch the zoom controls at ${width}`).toBe(false);
    expect(state.hintClipped, `the hint is not cut with an ellipsis at ${width}`).toBe(false);
    expect(state.hintWraps, `the hint wraps at ${width}`).toBe("normal");
    expect(state.hud!.x, `the HUD stays inside the canvas at ${width}`).toBeGreaterThanOrEqual(0);
    expect(state.rail!.x, `the rail is 12 px off the edge at ${width}`).toBe(12);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await frame();
  // One rail panel: history sits under a hairline inside it (T8, ADR-286).
  expect(state.panels).toBe(1);
  // The mockup's ink border and 16 px radius, not the old hairline pill. Chromium
  // reports the snapped used width of the 1.5 px token as 1 px.
  expect(state.railBorder).toBe("1px");
  expect(state.railRadius).toBe("16px");
  // Р1: one colour for every tool that works; the muted token only for real stops.
  // Access arrives after the first paint, so a tool can be dimmed for a frame and
  // transition into its colour; the rail settles on one colour for all of them.
  await expect
    .poll(async () => new Set((await frame()).tools).size, { timeout: 10_000 })
    .toBe(1);
  expect(new Set(state.selected).size, "one pressed tool").toBe(1);
  // The marker chip is the accent chosen; the glyph stays ink, so the background is
  // what tells the pressed tool apart (ADR-265 §3.7, ADR-286).
  expect(state.selectedBackground[0]).not.toBe(state.toolBackground[0]);
  expect(state.stops.length, "history is the only stop on a fresh board").toBeGreaterThan(0);
  const muted = await page.evaluate(
    () => getComputedStyle(document.querySelector(".tool-rail .rm-btn:disabled")!).color,
  );
  expect(state.stops.every((colour) => colour === muted)).toBe(true);
  // A tool that can explain itself is not dimmed: the connector has no selection here.
  await expect(
    page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Connector", exact: true }),
  ).toBeEnabled();

  await capture(page, page.locator(".tool-rail"), "rail");
  // The zoom value depends on where the test's sticky landed before the first fit, which
  // varies by run; this picture is about the bottom edge's layout, so it is masked.
  await captureClip(page, "canvas-bottom", { x: 0, y: 900 - 120, width: 1440, height: 120 }, [
    page.locator(".rm-zoom-value"),
  ]);

  // The voting line uses the same slot and the hint steps aside (§10.4, Н1). The note
  // the test just made is in scope, next to its nearest neighbour, so the artefact shows
  // two counters that a person can point at.
  const ids = await page.evaluate(
    (sticky) => {
      const probe = window as unknown as {
        __remo: { widgets: Array<{ id: string; x: number; y: number }> };
      };
      const widgets = probe.__remo.widgets;
      const note = widgets.find((widget) => widget.id === sticky)!;
      const other = widgets
        .filter((widget) => widget.id !== sticky)
        .sort(
          (a, b) =>
            Math.hypot(a.x - note.x, a.y - note.y) - Math.hypot(b.x - note.x, b.y - note.y),
        )[0]!;
      return [sticky, other.id];
    },
    stickyId,
  );
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ids, votesPerSubject: 3, minutes: 10, anonymous: false },
  });
  expect(created.status()).toBe(201);
  await expect(page.locator(".vote-board-bar")).toBeVisible();

  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const withVote = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { x: rect.x, right: rect.right };
      };
      const hud = box(".canvas-hud");
      const bar = box(".vote-board-bar");
      return {
        hint: Boolean(document.querySelector(".canvas-hint")),
        overlap: Boolean(hud && bar && hud.x < bar.right && bar.x < hud.right),
        inside: Boolean(bar && bar.right <= window.innerWidth && bar.x >= 0),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(withVote.hint, `no hint while voting at ${width}`).toBe(false);
    expect(withVote.overlap, `the voting line clears the zoom controls at ${width}`).toBe(false);
    expect(withVote.inside, `the voting line fits at ${width}`).toBe(true);
    expect(withVote.scrollWidth).toBeLessThanOrEqual(withVote.innerWidth);
  }

  // Fitted, a note is smaller on screen than the full counter: the number and one "+" at
  // the 24 px minimum target, without the words, so nothing covers the object (ADR-235).
  // The session clock counts down while the run goes: masked, or a slow run fails on 09:58.
  const voteClock = page.locator(".vote-board-clock");
  const chips = page.locator(".vote-chip");
  await expect(chips.first()).toHaveClass(/compact/);
  await expect(chips.first().getByRole("button")).toHaveCount(1);
  await expect(chips.first().getByRole("button", { name: /Vote for/ })).toBeVisible();
  // A resize may refit once more or not, depending on timing; one explicit fit makes the
  // overview frame the room at this width on every run.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(250);
  await capture(page, page.locator(".canvas-wrap"), "vote-chips-overview", [voteClock]);

  // The counter on the object (§10.3): the same corner on every object, and two of the
  // shapes a running session shows — «0 +» on a neighbour and my own vote in words.
  // Zoom in for the full form: at the fitted zoom the note has no room for it.
  for (let step = 0; step < 3; step += 1) {
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  await page.locator(".vote-chip").first().getByRole("button", { name: /Vote for/ }).click();
  await expect(page.locator(".vote-chip").first()).toHaveClass(/mine/);
  await capture(page, page.locator(".canvas-wrap"), "vote-chips", [voteClock]);

  // Both themes: the rail is a panel, not a strip of icons on the canvas edge.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAccount(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("Escape");
  // The same counters in the dark theme: the plate, the accent of my vote and the
  // muted "+" must all be readable there too (§6, both themes).
  await capture(page, page.locator(".canvas-wrap"), "vote-chips-dark", [voteClock]);
  await capture(page, page.locator(".tool-rail"), "rail-dark");
});

/**
 * The header and its four menus (ADR-119).
 *
 * The PNGs are the artefact a person reviews; the assertions are the frame: 52 px, one
 * row, no horizontal scroll at the three widths the brief names, and every menu inside
 * the viewport rather than clipped by its right edge.
 */
test("the header stays on one row and its menus fit the viewport", async ({ page }) => {
  await freshBoard(page, "visual-header", { user: "Alex Bone" });
  // The account card prints the real handle. Registration normally derives it from a
  // unique test email, so set the mockup's handle through the profile API for capture.
  const me = await (await page.request.get("/api/auth/me")).json();
  const headers = { "X-CSRF-Token": me.csrfToken };
  const saved = await page.request.patch("/api/auth/me", { headers, data: { handle: "aka-jag" } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  try {
    await captureHeaderMenus(page);
  } finally {
    const restored = await page.request.patch("/api/auth/me", { headers, data: { handle: me.user.handle } });
    expect(restored.ok(), await restored.text()).toBeTruthy();
  }
});

async function captureHeaderMenus(page: Page) {
  // The first-use hint hides itself after six seconds, so whether it is in a capture
  // depended on how fast the run got there. This test is about the header: open the
  // room as a returning visitor, who has already seen the hint.
  await page.evaluate(() => {
    window.localStorage.setItem("remo.canvas.hint", "seen");
    const identity = JSON.parse(window.localStorage.getItem("remo.identity")!);
    window.localStorage.setItem("remo.identity", JSON.stringify({ ...identity, color: "#1a6ad8" }));
  });
  await page.reload();
  // Let the room fit at its initial viewport before testing the header at other widths.
  await waitForBoardEditor(page);
  await settleCamera(page);
  await expect(page.locator(".canvas-hint")).toHaveCount(0);

  for (const width of [1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const frame = await page.evaluate(() => {
      const header = document.querySelector(".topbar")!;
      const box = header.getBoundingClientRect();
      return {
        height: Math.round(box.height),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(frame.height, `header height at ${width}`).toBe(52);
    expect(frame.scrollWidth, `horizontal overflow at ${width}`).toBeLessThanOrEqual(
      frame.innerWidth,
    );
  }

  await page.setViewportSize({ width: 1440, height: 900 });

  // §10 acceptance: no emoji or text glyph stands in for an icon, one primary button.
  const header = await page.locator(".topbar").innerText();
  expect(header).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  await expect(page.locator(".topbar .rm-btn-primary")).toHaveCount(1);

  const menus: [string, () => Promise<void>, string][] = [
    ["board menu", () => openBoardMenu(page), "topbar-board-menu"],
    ["run", () => openFacilitation(page), "topbar-facilitation"],
    ["people", () => openPeople(page), "topbar-people"],
    ["account", () => openAccount(page), "topbar-account"],
  ];
  for (const [name, open, file] of menus) {
    await open();
    const surface = page.locator(".rm-menu, .rm-popover").last();
    await expect(surface, name).toBeVisible();
    const box = await surface.boundingBox();
    expect(box, `${name} has a box`).not.toBeNull();
    expect(box!.x, `${name} starts inside the viewport`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${name} ends inside the viewport`).toBeLessThanOrEqual(1440);
    await capture(page, page.locator(".topbar").locator("xpath=.."), file);
    await page.keyboard.press("Escape");
    await expect(surface, `${name} closes on Escape`).toHaveCount(0);
  }

  // Both themes, with a menu open: the header is one surface, the menu another.
  await openAccount(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await capture(page, page.locator(".app"), "topbar-dark");
}

/**
 * The brand sign on every surface a new person meets (ADR-272, spec §3.8).
 *
 * The landing's coral circle and blue square are the product's; the smile is graphite on
 * paper and paper in the dark theme. The captures are the artefact: a second picture or
 * an inverted one shows here.
 */
test("the room header, home, help and sign-in carry the same mark in both themes", async ({
  page,
}) => {
  await page.goto("/?lang=en");
  await page.locator(".home-empty").getByRole("button", { name: "Sign in", exact: true }).click();
  await capture(page, page.locator(".auth-page"), "brand-sign-in");
  await page.keyboard.press("Escape");

  const account = await freshBoard(page, "visual-brand");
  await goAllRooms(page);
  await capture(page, page.locator(".home-topbar"), "brand-home");

  await page.goto("/help/en");
  await capture(page, page.locator(".help-topbar"), "brand-help");

  await openBoard(page, account.slug, { lang: "en" });
  await setAccountTheme(page, "dark");
  await page.goto("/help/en");
  await capture(page, page.locator(".help-topbar"), "brand-help-dark");
});

/**
 * A kanban room and the file its export makes (ADR-267 §2.1).
 *
 * The screen and the picture share one painter, so the two baselines are a pair: column
 * headers with counts, cards in their column's colour, the green ground and the title
 * plate. The export is shown at a fitted width; the file itself is 2× the board box.
 */
test("a kanban room and its export show the same picture", async ({ page }, testInfo) => {
  await freshBoard(page, "visual-kanban");
  await capture(page, page.locator(".app"), "board-kanban");
  await exportRoom(page, testInfo, "board-kanban-export", [5316, 1496], "kanban-export.png");
  await exportRoom(page, testInfo, "board-kanban-export-pdf", [5316, 1496], "kanban-export.pdf");
});

/**
 * The plan preview (ADR-188), on data the fake provider makes identical on every run.
 *
 * The fixture is two notes and one line, so the artefact shows the whole reading: the
 * room with the dashed plan in it, and the task panel with the counts and the bounds.
 */
test("the agent plan preview is readable and fits the viewport", async ({ page }) => {
  await agentBoard(page, "visual-plan");
  await openAgentMenu(page);
  await page.getByRole("menuitem", { name: /Ask the agent/ }).click();
  const agents = page.getByRole("dialog", { name: "New task" });
  await expect(agents).toBeVisible();
  await agents.getByRole("button", {name: "Agent settings"}).click();
  await agents.getByRole("combobox", { name: "Agent", exact: true }).selectOption({
    label: "Planner",
  });
  await agents.getByRole("button", {name: "Agent settings"}).click();
  await agents.locator('.agent-skill-picker label:has(input[value="brief-to-board"])').click();

  await page
    .getByLabel("What should it create?")
    .fill("Соедини две заметки FAKE_PLAN_CONNECTED");
  await page.getByRole("button", { name: "Create draft", exact: true }).click();

  const plan = page.getByRole("dialog", { name: "Agent plan" });
  await expect(plan).toBeVisible({ timeout: 20_000 });
  // Stable data: two objects, one connector, three actions, drawn in the room.
  await expect(plan).toContainText("Objects: 2 · connectors: 1 · actions: 3");
  const drawn = await page.evaluate(() => window.__remo.proposal);
  expect(drawn?.blocks).toHaveLength(2);
  expect(drawn?.lines).toHaveLength(1);

  const box = await plan.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);

  // The plan's hull breathes in canvas time, which a screenshot cannot freeze; calm
  // animations hold it at full opacity, so the frame is deterministic.
  await calmMotion(page);
  // The mouse still sits where the submit button was; it may hover "Reject" and paint a
  // hover plate into a picture that is about the plan, not the pointer.
  await page.mouse.move(4, 400);
  await capture(page, page.locator(".app"), "agent-plan");
  await loudMotion(page);
});

/**
 * The tidy preview (ADR-143, ADR-188): the notes where they are and their dashed ghosts
 * where they go, the block hull and the task panel, on a deterministic prefix layout. The model is the fake provider, so the
 * note text and the block title are identical on every run.
 */
test("the tidy preview shows before and after and fits the viewport", async ({ page }) => {
  await agentBoard(page, "visual-tidy");
  const rows = [
    { x: -520, y: 260, text: "US-3: pay" },
    { x: 80, y: -180, text: "US-1: browse" },
    { x: 620, y: 420, text: "US-10: refund" },
    { x: 260, y: 60, text: "US-2: cart" },
    { x: -320, y: -420, text: "US-5: ship" },
  ];
  // The visible paper tilt is keyed by ID, so these five notes need repeatable identities.
  for (const [index, row] of rows.entries()) {
    await seedStableNote(page, { id: `visual-tidy-note-${index}`, ...row, width: 160, height: 180 });
  }
  await expect.poll(() => page.evaluate(() => window.__remo.widgets.length)).toBe(5);
  // The board fits itself to the seeded content after the sync lands; ask for the whole
  // board explicitly, so every note is on screen and the camera is where we read it.
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(400);

  const geometry = await page.evaluate(() => {
    const probe = window.__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return { camera: probe.camera, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
  });
  const toClient = (world: { x: number; y: number }) => ({
    x: geometry.rect.left + geometry.rect.width / 2 + (world.x - geometry.camera.x) * geometry.camera.zoom,
    y: geometry.rect.top + geometry.rect.height / 2 + (world.y - geometry.camera.y) * geometry.camera.zoom,
  });
  // One marquee from the empty margin around the fitted content: no bar exists before
  // the selection, so nothing can cover the press, and the notes are all inside.
  const start = { x: geometry.rect.left + 6, y: geometry.rect.top + 6 };
  const end = {
    x: geometry.rect.left + geometry.rect.width - 6,
    y: geometry.rect.top + geometry.rect.height - 6,
  };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__remo.selectedIds.length))
    .toBe(5);

  await page.getByRole("button", { name: "Tidy up", exact: true }).click();
  const tidy = page.getByRole("dialog", { name: "Tidy up selection" });
  await expect(tidy).toBeVisible();
  await tidy.getByRole("button", { name: "Tidy up", exact: true }).click();
  const plan = page.locator(".agent-task-panel[data-tidy]");
  await expect(plan).toBeVisible({ timeout: 20_000 });
  await expect(plan).toContainText("Moves: 5");
  await expect(plan).toContainText("Blocks: US");
  const drawn = await page.evaluate(() => window.__remo.proposal);
  expect(drawn?.moves).toHaveLength(5);
  expect(drawn?.blocks.filter((block) => block.type === "frame")).toHaveLength(1);

  const box = await plan.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);

  const clearance = () => page.evaluate(() => {
    const surface = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    const rail = document.querySelector(".tool-rail-panel")!.getBoundingClientRect();
    const panel = document.querySelector(".agent-task-panel[data-tidy]")!.getBoundingClientRect();
    const hud = document.querySelector(".canvas-hud")!.getBoundingClientRect();
    const { camera, proposal } = window.__remo;
    const bounds = proposal!.bounds!;
    const x = surface.left + surface.width / 2 + (bounds.x - camera.x) * camera.zoom;
    const y = surface.top + surface.height / 2 + (bounds.y - camera.y) * camera.zoom;
    return Math.min(x - rail.right, panel.left - x - bounds.width * camera.zoom,
      y - surface.top, hud.top - y - bounds.height * camera.zoom);
  });
  // The automatic fit and the explicit Fit action keep both the original notes and
  // the preview clear of the rail, the HUD and the task panel.
  await expect.poll(clearance).toBeGreaterThan(4);
  const fitted = await page.evaluate(() => window.__remo.camera);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__remo.camera.zoom)).toBeGreaterThan(fitted.zoom);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__remo.camera)).toEqual(fitted);
  await expect.poll(clearance).toBeGreaterThan(4);

  // The pointer last clicked a dialog button where the bar now stands; park it so a
  // hover state cannot become part of the picture.
  await page.mouse.move(0, 0);
  await calmMotion(page);
  await capture(page, page.locator(".app"), "agent-plan-tidy");
  await loudMotion(page);
});

test("the section panel shows the table and its axes", async ({ page }) => {
  const account = await register(page, "visual-section");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    title: "Section",
  });

  await openBoard(page, account.slug);
  await page.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
  // The note is the table's content, and its tilt is a hash of its id: a fixed id keeps
  // this picture the same on every run (ADR-265 §3.2).
  await seedStableNote(page, {
    id: "visual-section-note",
    x: 0,
    y: 0,
    width: 160,
    height: 180,
    text: "Inside",
    parentId: frameId,
  });
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string }> } }).__remo.widgets.some(
            (widget) => widget.id === id,
          ),
        frameId,
      ),
    )
    .toBe(true);
  const frame = await page.evaluate((id) => {
    const probe = window as unknown as {
      __remo: { widgets: Array<{ id: string; x: number; y: number; height: number }> };
    };
    return probe.__remo.widgets.find((widget) => widget.id === id)!;
  }, frameId);
  const point = await page.evaluate(({ x, y }) => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (y - probe.camera.y) * probe.camera.zoom,
    };
  }, { x: frame.x, y: frame.y - frame.height / 2 + 24 });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([frameId]);

  await ensureProperties(page);
  await openFold(page, "More settings");
  const panel = page.locator(".section-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  const layoutDialog = page.locator(".section-layout-card");
  await expect(layoutDialog).toBeVisible();
  await layoutDialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(panel.locator(".section-axis-row")).toHaveCount(3);
  await page.getByRole("button", { name: "Columns: Column 1" }).click();
  await expect(panel.getByLabel("Axis name")).toHaveValue("Column 1");
  // Under D4 (ADR-237) the selected section, including the open axis editor, fits at 900px.
  const body = page.locator("aside.inspector .inspector-body");
  expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  const moveRight = panel.getByRole("button", {name: "Move right"});
  const deleteSection = panel.getByRole("button", {name: "Delete section", exact: true});
  // A section carries no tags, so its panel does not offer them (ADR-102, ADR-379).
  await expect(body.locator(".tags-fold")).toHaveCount(0);
  const last = body.locator(".name-link-fold > summary");
  for (const control of [moveRight, deleteSection, last]) {
    await expect(control).toBeInViewport({ratio: 1});
    expect(await control.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
  }
  // An empty header size is Auto, named by the field itself rather than a bare unit.
  const headerHeight = panel.getByRole("spinbutton", { name: "Header height" });
  await expect(headerHeight).toHaveAttribute("placeholder", "Auto");
  await expect(panel.locator(".table-header-size .rm-input-affix")).toHaveCount(0);
  const fitSectionClearOfRail = async () => {
    await page.getByRole("button", { name: "Fit", exact: true }).click();
    await expect.poll(() => page.evaluate(id => {
      const { camera, widgets } = (window as unknown as { __remo: {
        camera: { x: number; zoom: number }; widgets: { id: string; x: number; width: number }[];
      }}).__remo;
      const section = widgets.find(widget => widget.id === id)!;
      const canvas = document.querySelector(".layer.overlay")!.getBoundingClientRect();
      const rail = document.querySelector(".tool-rail-panel")!.getBoundingClientRect();
      const left = canvas.left + canvas.width / 2 + (section.x - section.width / 2 - camera.x) * camera.zoom;
      // The left header holds Row 1. The entire section must clear the rail and the inspector.
      return left > rail.right && left + section.width * camera.zoom < canvas.right;
    }, frameId)).toBe(true);
  };
  await fitSectionClearOfRail();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);

  await page.waitForTimeout(300);
  await capture(page, page.locator(".app"), "section-panel");

  // The header fields and Auto labels also have their own picture.
  const headerGroup = panel.locator(".table-header-group");
  await headerGroup.scrollIntoViewIfNeeded();
  await capture(page, headerGroup, "section-panel-header");
  // A deliberate zoom survives closing and reopening the inspector.
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  const currentCamera = () => page.evaluate(() => (window as unknown as {
    __remo: { camera: { x: number; y: number; zoom: number } };
  }).__remo.camera);
  const chosenCamera = await currentCamera();
  await page.getByRole("button", { name: "Hide the panel" }).click();
  await expect(panel).toBeHidden();
  await page.keyboard.press("Alt+Enter");
  await expect(page.locator("aside.inspector")).toBeVisible();
  await openFold(page, "More settings");
  await expect(panel).toBeVisible();
  expect(await currentCamera()).toEqual(chosenCamera);
  await page.setViewportSize({width: 1440, height: 600});
  expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  await last.focus();
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ratio: 1});
  expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole("button", { name: "Hide the panel" }).click();
  await fitSectionClearOfRail();
});

/** World point → client point for the canvas, the same inverse the handlers use. */
async function canvasView(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as {
      __remo?: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      camera: probe?.camera ?? { x: 0, y: 0, zoom: 1 },
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  });
}

/** Fit is deterministic: the same content always lands at the same zoom. */
async function zoomInToReadable(page: Page) {
  await page.getByRole("button", { name: "Fit" }).click();
  await page.waitForTimeout(250);
}

function clientPoint(
  view: Awaited<ReturnType<typeof canvasView>>,
  world: { x: number; y: number },
) {
  return {
    x: view.rect.left + view.rect.width / 2 + (world.x - view.camera.x) * view.camera.zoom,
    y: view.rect.top + view.rect.height / 2 + (world.y - view.camera.y) * view.camera.zoom,
  };
}

/**
 * A block selection: one box with handles, quiet rings on the members (ADR-211).
 *
 * The badge is the written form of the same state, so the baseline shows both the chrome
 * and the sentence a person reads.
 */
test("a block selection shows one box and its composition", async ({ page }) => {
  const account = await register(page, "visual-block");
  await seedNote(page, account.boardId, { x: -320, y: 0 });
  await seedNote(page, account.boardId, { x: 0, y: 0 });
  await seedNote(page, account.boardId, { x: 320, y: 0 });
  await openBoard(page, account.slug);
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  await page.waitForTimeout(400);
  await zoomInToReadable(page);

  const view = await canvasView(page);
  // One marquee instead of three shift-clicks: a missed click must not turn the
  // baseline into a different selection.
  const startPoint = { x: view.rect.left + 90, y: view.rect.top + 90 };
  const endPoint = {
    x: view.rect.left + view.rect.width - 90,
    y: view.rect.top + view.rect.height - 90,
  };
  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(endPoint.x, endPoint.y, { steps: 10 });
  await page.mouse.up();

  const selected = await page.evaluate(
    () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds.length,
  );
  expect(selected).toBe(3);
  await expect(page.locator(".selection-badge")).toContainText("3 objects");
  await expect(page.locator(".selection-badge")).toContainText("3 can be resized");
  await capture(page, page.locator(".canvas-wrap"), "selection-block");

  const notes = await page.evaluate(() => {
    const list = (window as unknown as {
      __remo: { widgets: Array<{ type: string; x: number; y: number; width: number; height: number }> };
    }).__remo.widgets;
    return list
      .filter((widget) => widget.type === "sticky_note")
      .map((widget) => ({ x: widget.x, y: widget.y, width: widget.width, height: widget.height }));
  });

  const right = Math.max(...notes.map((note) => note.x + note.width / 2));
  const bottom = Math.max(...notes.map((note) => note.y + note.height / 2));
  const gap = 7 / view.camera.zoom;
  const corner = clientPoint(view, { x: right + gap, y: bottom + gap });
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x - 700 / view.camera.zoom, corner.y - 500 / view.camera.zoom, { steps: 10 });
  await expect(page.locator(".canvas-limit")).toBeVisible();
  await capture(page, page.locator("body"), "selection-min-stop");
  await page.mouse.up();
});

/**
 * A connector label with explicit lines (ADR-213): Enter is a line, the chip covers the
 * line and stays on `labelAt`.
 */
test("a connector label keeps its lines", async ({ page }) => {
  const account = await register(page, "visual-label");
  await openBoard(page, account.slug);
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  // Fixed ids: the notes' tilt is a hash of their id (ADR-265 §3.2), and this picture is
  // compared byte for byte. The save state proves the server has them before the
  // connector command reads the document.
  await watchSave(page);
  const from = await seedStableNote(page, { id: "visual-label-from", x: -260, y: 0, width: 160, height: 180 });
  const to = await seedStableNote(page, { id: "visual-label-to", x: 260, y: 0, width: 160, height: 180 });
  await savedAfterEdit(page);
  await seedConnector(page, account.boardId, from, to);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __remo?: { widgets?: Array<{ type: string }> } }).__remo?.widgets?.filter(
            (widget) => widget.type === "connector",
          ).length ?? 0,
      ),
    )
    .toBe(1);
  await page.waitForTimeout(400);
  await zoomInToReadable(page);

  const view = await canvasView(page);
  const middle = clientPoint(view, { x: 0, y: 0 });
  await page.mouse.dblclick(middle.x, middle.y);
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await editor.fill("Проверить заказ\nСогласовать с\nфинансовым отделом");
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);
  await capture(page, page.locator(".canvas-wrap"), "label-wrap");
});

/**
 * The five shape kinds, the kind switch and connectors on the new outlines (ADR-271).
 *
 * Drawn through the same pointer path a person uses, so the baseline covers the rounded
 * rectangle and the triangle as painted objects, and the two connectors show that a line
 * meets a triangle's slanted edge and a diamond's vertex instead of the box corner.
 */
test("shapes: five kinds, the kind switch and connectors on the outline", async ({ page }) => {
  const account = await freshBoard(page, "visual-shapes", { template: "empty" });
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  await page.waitForTimeout(400);

  const draw = async (
    kind: "rectangle" | "round_rectangle" | "ellipse" | "diamond" | "triangle",
    at: { x: number; y: number },
    size: { width: number; height: number },
  ): Promise<string> => {
    const view = await canvasView(page);
    if (kind === "rectangle") await page.keyboard.press("r");
    else if (kind === "ellipse") await page.keyboard.press("o");
    else {
      await page.getByRole("toolbar", { name: "Tools" })
        .getByRole("button", { name: "Shape variants" })
        .click();
      const names = {
        round_rectangle: "Rounded rectangle",
        diamond: "Diamond",
        triangle: "Triangle",
      } as const;
      await page.getByRole("button", { name: names[kind], exact: true }).click();
    }
    const start = clientPoint(view, at);
    const end = {
      x: start.x + size.width * view.camera.zoom,
      y: start.y + size.height * view.camera.zoom,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    return page.evaluate(
      () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds[0]!,
    );
  };

  const rounded = await draw("round_rectangle", { x: -620, y: -240 }, { width: 260, height: 140 });
  const rectangle = await draw("rectangle", { x: -280, y: -240 }, { width: 200, height: 120 });
  const ellipse = await draw("ellipse", { x: 20, y: -240 }, { width: 200, height: 140 });
  const diamond = await draw("diamond", { x: 320, y: -240 }, { width: 200, height: 140 });
  const triangle = await draw("triangle", { x: -620, y: 40 }, { width: 220, height: 160 });

  const labels: Array<[string, string]> = [
    [rounded, "Заявка"],
    [rectangle, "Правило"],
    [ellipse, "Проверка"],
    [diamond, "Вопрос"],
    [triangle, "Риск"],
  ];
  for (const [id, text] of labels) {
    // Deselect the previous shape so its bar cannot cover the next label's entry point.
    await page.keyboard.press("Escape");
    // Corners of a bounding box can be outside the actual shape.
    const at = await page.evaluate((wanted) => {
      const widget = window.__remo.widgets.find((entry) => entry.id === wanted);
      return widget ? { x: widget.x, y: widget.y } : null;
    }, id);
    expect(at).not.toBeNull();
    if (!at) throw new Error(`The drawn shape ${id} is missing`);
    const point = clientPoint(await canvasView(page), at);
    await page.mouse.dblclick(point.x, point.y);
    const editor = page.locator(".inline-editor");
    await expect(editor).toBeVisible();
    await editor.fill(text);
    await page.keyboard.press("Escape");
  }
  await seedConnector(page, account.boardId, rounded, triangle);
  await seedConnector(page, account.boardId, rectangle, ellipse);
  await seedConnector(page, account.boardId, ellipse, diamond);
  await expect(page.locator(".inline-editor")).toHaveCount(0);

  // Fit frames the whole board, not the last shape: selection would narrow the frame.
  await page.keyboard.press("Escape");
  await zoomInToReadable(page);
  // The middle rectangle keeps the bar inside the viewport; the five shapes stay visible.
  const point = clientPoint(await canvasView(page), { x: -180, y: -180 });
  await page.mouse.click(point.x, point.y);
  const bar = page.getByRole("toolbar", { name: "Object properties" });
  await expect(bar.getByRole("button", { name: /Kind: Rectangle/ })).toBeVisible();
  await calmMotion(page);
  await capture(page, page.locator(".canvas-wrap"), "shapes");
});

/** The hard ink shadow of the third level (ADR-267, T4).
 *
 * One shape carries "Cardboard": the photo shows the offset silhouette with no blur in
 * the light theme, and the same object in the dark theme, where the level is painted as
 * "Floating" until the dark cardboard arrives (ADR-265, stage 6).
 */
test("cardboard casts a hard shadow in light and falls back to floating in dark", async ({
  page,
}) => {
  await freshBoard(page, "visual-cardboard", { template: "empty" });
  await createShape(page, "Ellipse");

  const at = await page.evaluate(() => {
    const probe = (window as unknown as {
      __remo?: { widgets: Array<{ type: string; x: number; y: number }> };
    }).__remo;
    const one = probe?.widgets.find((widget) => widget.type === "shape");
    return one ? { x: one.x, y: one.y } : null;
  });
  if (!at) throw new Error("the shape was not created");
  const view = await canvasView(page);
  const point = clientPoint(view, at);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await editor.fill("Проверка");
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);

  await ensureProperties(page);
  await page.getByRole("combobox", { name: "Shadow", exact: true }).selectOption("cardboard");
  await page.keyboard.press("Escape");
  await zoomInToReadable(page);
  await page.keyboard.press("Escape");
  await calmMotion(page);
  await capture(page, page.locator(".canvas-wrap"), "elevation");

  await openAccount(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Close the account menu: its handle carries a per-run account suffix, and the
  // screenshot is about the canvas, not about that random string.
  await page.keyboard.press("Escape");
  await expect(page.locator(".rm-popover")).toHaveCount(0);
  await calmMotion(page);
  await capture(page, page.locator(".canvas-wrap"), "elevation-dark");
});

/** A shape that grew for its text (ADR-214): width unchanged, height down. */
test("a shape grows for its text", async ({ page }) => {
  const account = await register(page, "visual-shape-grow");
  await openBoard(page, account.slug);
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  await page.waitForTimeout(400);
  await zoomInToReadable(page);

  await createShape(page, "Rectangle");

  const at = await page.evaluate(() => {
    const probe = (window as unknown as {
      __remo?: { widgets: Array<{ type: string; x: number; y: number }> };
    }).__remo;
    const one = probe?.widgets.find((widget) => widget.type === "shape");
    return one ? { x: one.x, y: one.y } : null;
  });
  if (!at) throw new Error("the shape was not created");
  const view = await canvasView(page);
  const point = clientPoint(view, at);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await editor.fill(
    "Подпись диаграммы, которой нужно больше места, чем было у прямоугольника. ".repeat(10),
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);

  // Wait for the growth itself, not for a guessed delay: the shape is taller than when
  // it was created, then Fit frames it, so the label is legible in the baseline.
  const height = () =>
    page.evaluate(() => {
      const probe = (window as unknown as {
        __remo?: { widgets: Array<{ type: string; height: number }> };
      }).__remo;
      return probe?.widgets.find((widget) => widget.type === "shape")?.height ?? 0;
    });
  await expect.poll(height).toBeGreaterThan(200);
  // Fit frames the grown box, which is what makes the label legible in the baseline;
  // two steps back leave a margin, so the frame shows a box on a board rather than one
  // border lying on the viewport edge.
  await zoomInToReadable(page);
  const zoom = () =>
    page.evaluate(
      () =>
        (window as unknown as { __remo?: { camera: { zoom: number } } }).__remo?.camera.zoom ?? 0,
    );
  const fitted = await zoom();
  // Two steps of 1.2 are 1.44; the poll only has to see most of that, not an exact value.
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(zoom).toBeLessThan(fitted / 1.35);

  // The first line of a painted block sits inside the padding. Measuring the ascent
  // against the wrong baseline mode drew it a few pixels too high and a fitted label
  // touched the top border, so the gap is asserted, not just photographed.
  const gap = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.board")!;
    const ctx = canvas.getContext("2d")!;
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const dark = (x: number, y: number) => data[(y * width + x) * 4]! < 100;
    const counts: number[] = [];
    for (let y = 0; y < height; y += 1) {
      let count = 0;
      for (let x = 0; x < width; x += 2) if (dark(x, y)) count += 1;
      counts.push(count);
    }
    const borderCount = Math.max(...counts);
    let border = counts.indexOf(borderCount);
    // The outline is a few pixels thick; step past it before looking for the label.
    while (border < height && counts[border]! > borderCount * 0.8) border += 1;
    for (let y = border; y < Math.min(height, border + 120); y += 1) {
      if (counts[y]! > 30) return (y - border) / (window.devicePixelRatio || 1);
    }
    return 0;
  });
  const stretched = await zoom();
  // Padding is 8 world px at the shape's floor; the first line's ink starts below it.
  expect(gap).toBeGreaterThan(8 * stretched * 0.7);
  await page.keyboard.press("Escape");
  await expect(page.locator(".selection-badge")).toHaveCount(0);
  // Fit keeps focus, and its tooltip would land in the frame: blur it, park the
  // cursor on the grid, and wait for the tooltip to be gone rather than for a delay.
  const canvas = await canvasView(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(canvas.rect.left + canvas.rect.width - 40, canvas.rect.top + 100);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await capture(page, page.locator(".canvas-wrap"), "shape-grow");
});

/**
 * Headings, lists and a checklist on the board (ADR-252 §7).
 *
 * The text and the note are seeded through the same delta the future toolbar will send,
 * because the editor's line-format tools are a later stage. The baseline is the painter:
 * heading sizes, three list levels, computed numbers, a checked item and a link.
 */
test("headings, lists and a checklist read on the canvas in both themes", async ({ page }) => {
  const account = await register(page, "visual-rich-blocks");
  const body = await seedObject(page, account.boardId, {
    type: "text",
    x: -200,
    y: 0,
    width: 440,
    height: 320,
    content: "",
    style: { fontSize: 16 },
  });
  const noteId = "visual-rich-note";
  await openBoard(page, account.slug);
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  // The note's tilt is a hash of its id (ADR-265 §3.2); a fixed id keeps this picture the
  // same on every run, while the blocks below still come through the editor's delta.
  await seedStableNote(page, {
    id: noteId,
    x: 320,
    y: 0,
    width: 220,
    height: 200,
    style: { fontSize: 16 },
  });
  await page.waitForTimeout(400);

  await page.evaluate(
    ({ body, note }) => {
      const probe = (window as unknown as {
        __remo: {
          setDelta: (id: string, delta: Array<{ insert: string; attributes?: Record<string, unknown> }>) => void;
        };
      }).__remo;
      probe.setDelta(body, [
        { insert: "План релиза" },
        { insert: "\n", attributes: { block: "h1" } },
        { insert: "Что проверить" },
        { insert: "\n", attributes: { block: "h2" } },
        { insert: "Сборка проходит" },
        { insert: "\n", attributes: { block: "bullet" } },
        { insert: "Тесты зелёные" },
        { insert: "\n", attributes: { block: "bullet", indent: 1 } },
        { insert: "Ревью пройдено" },
        { insert: "\n", attributes: { block: "bullet", indent: 2 } },
        { insert: "Собрать отчёт" },
        { insert: "\n", attributes: { block: "ordered" } },
        { insert: "Показать команде" },
        { insert: "\n", attributes: { block: "ordered" } },
        { insert: "Отправить ссылку" },
        { insert: "\n", attributes: { block: "check", checked: true } },
        { insert: "Дождаться ответа" },
        { insert: "\n", attributes: { block: "check" } },
        { insert: "Документация: " },
        { insert: "example.com/docs", attributes: { href: "https://example.com/docs" } },
        { insert: " и " },
        { insert: "npm run build", attributes: { code: true } },
      ]);
      probe.setDelta(note, [
        { insert: "Чек-лист на бумаге" },
        { insert: "\n", attributes: { block: "h2" } },
        { insert: "Готово" },
        { insert: "\n", attributes: { block: "check", checked: true } },
        { insert: "Осталось" },
        { insert: "\n", attributes: { block: "check" } },
      ]);
    },
    { body, note: noteId },
  );

  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await zoomInToReadable(page);
  // The document materialized the block lines: the painter is not looking at guesses.
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; lines: unknown[] | null }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.lines?.length ?? 0,
        body,
      ),
    )
    .toBeGreaterThan(5);

  await capture(page, page.locator(".canvas-wrap"), "rich-blocks");

  await setTheme(page, "dark");
  await page.waitForTimeout(300);
  await capture(page, page.locator(".canvas-wrap"), "rich-blocks-dark");
  await setTheme(page, "light");

  // A checkbox on the board toggles without opening the editor (ADR-252 §8). The probe
  // answers the same question the pointer handler asks, so the test finds the marker
  // exactly where a person would click.
  const view = await canvasView(page);
  const box = await page.evaluate((id) => {
    const probe = (window as unknown as {
      __remo: { widgets: Array<{ id: string; x: number; y: number; width: number; height: number }> };
    }).__remo;
    const one = probe.widgets.find((widget) => widget.id === id);
    return one ? { x: one.x, y: one.y, width: one.width, height: one.height } : null;
  }, noteId);
  if (!box) throw new Error("the note disappeared");
  let target: { x: number; y: number; line: number } | null = null;
  for (let y = box.y - box.height / 2 + 4; y < box.y + box.height / 2 && !target; y += 6) {
    for (let x = box.x - box.width / 2 + 4; x < box.x + box.width / 2; x += 6) {
      const point = clientPoint(view, { x, y });
      const hit = await page.evaluate(
        ({ x: clientX, y: clientY }) =>
          (window as unknown as { __remo: { probe: (x: number, y: number) => { text: { kind: string; line: number } | null } } })
            .__remo.probe(clientX, clientY).text,
        point,
      );
      if (hit?.kind === "checkbox") {
        target = { ...point, line: hit.line };
        break;
      }
    }
  }
  if (!target) throw new Error("the checklist marker was not among the hit targets");
  const before = await page.evaluate(
    ({ id, line }) =>
      Boolean(
        (window as unknown as { __remo: { widgets: Array<{ id: string; lines: Array<{ checked: boolean }> | null }> } })
          .__remo.widgets.find((widget) => widget.id === id)?.lines?.[line]?.checked,
      ),
    { id: noteId, line: target.line },
  );
  await page.mouse.click(target.x, target.y);
  await expect(page.locator(".inline-editor")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        ({ id, line }) =>
          Boolean(
            (window as unknown as { __remo: { widgets: Array<{ id: string; lines: Array<{ checked: boolean }> | null }> } })
              .__remo.widgets.find((widget) => widget.id === id)?.lines?.[line]?.checked,
          ),
        { id: noteId, line: target!.line },
      ),
    )
    .toBe(!before);
});

/**
 * A note that cannot show all its text (ADR-214): the mark sits in the corner and the
 * badge says it in words, so the state is not colour-only.
 */
test("a clipped label is marked and named", async ({ page }) => {
  const account = await register(page, "visual-text-overflow");
  await openBoard(page, account.slug);
  await page.waitForFunction(() => {
    const probe = (window as unknown as { __remo?: { camera?: unknown } }).__remo;
    return !!probe?.camera;
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => document.fonts.ready);
  await zoomInToReadable(page);

  const id = await addSticky(page);
  const at = await page.evaluate((noteId) => {
    const probe = (window as unknown as {
      __remo?: { widgets: Array<{ id: string; x: number; y: number }> };
    }).__remo;
    const one = probe?.widgets.find((widget) => widget.id === noteId);
    return one ? { x: one.x, y: one.y } : null;
  }, id);
  if (!at) throw new Error("the note was not created");
  const view = await canvasView(page);
  const point = clientPoint(view, at);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator(".inline-editor");
  await expect(editor).toBeVisible();
  await editor.fill(
    "Заметка, в которую не помещается весь текст, и это видно по знаку в углу. ".repeat(16),
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);

  // Fit frames the note closely; step back until the mark and the letters are readable.
  await zoomInToReadable(page);
  const zoom = () =>
    page.evaluate(
      () =>
        (window as unknown as { __remo?: { camera: { zoom: number } } }).__remo?.camera.zoom ?? 0,
    );
  for (let step = 0; step < 8 && (await zoom()) > 1.8; step += 1) {
    await page.getByRole("button", { name: "Zoom out" }).click();
  }
  await expect.poll(zoom).toBeLessThanOrEqual(1.8);

  const framed = await page.evaluate((noteId) => {
    const probe = (window as unknown as {
      __remo?: { widgets: Array<{ id: string; x: number; y: number }> };
    }).__remo;
    const one = probe?.widgets.find((widget) => widget.id === noteId);
    return one ? { x: one.x, y: one.y } : null;
  }, id);
  if (!framed) throw new Error("the note disappeared");
  const framedView = await canvasView(page);
  const spot = clientPoint(framedView, framed);
  await page.mouse.click(spot.x, spot.y);
  const badge = page.locator(".selection-badge");
  await expect(badge).toContainText("Sticky note");
  await expect(badge).toContainText("Text does not fit");
  await page.mouse.move(framedView.rect.left + framedView.rect.width - 40, framedView.rect.top + 100);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await capture(page, page.locator(".canvas-wrap"), "text-overflow");
});

/**
 * Room access after the M3 pilot (sketch D1): labelled fields, one primary action, the
 * public link on, a group heading per block. The link holds the room id, so it is masked.
 */
test("room access reads as one form", async ({ page }) => {
  await freshBoard(page, "visual-share");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Invite to the room" });
  await dialog.locator(".share-guest-head .rm-switch").click();
  await expect(dialog.getByRole("switch", { name: "Guest link" })).toBeChecked();
  await capture(page, dialog, "share", [dialog.getByRole("textbox", { name: "Guest link" })]);
});

/**
 * Pictures on a board (`spec/images.md` §9.1–§9.3, §9.5, §9.7) and the storage tab
 * (§9.8). The captures are the evidence a reviewer looks at; the assertions keep them
 * from becoming a screenshot of an empty state that happens to be stable.
 */
test("the image states are readable in both themes", async ({ page }) => {
  // Ten captures, two of them with a held upload: the default budget is for one screen.
  test.setTimeout(180_000);
  const account = await register(page, "visual-images");
  await openBoard(page, account.slug, { template: "empty" });
  // Two notes at the edges keep the first-use card out of the captures and leave the
  // centre free for the drop frame and the upload placeholder. Fixed ids: a note's tilt
  // is a hash of its id (ADR-265 §3.2), so a random one would change every run's picture.
  await watchSave(page);
  await seedStableNote(page, { id: "visual-images-left", x: -700, y: 0, width: 160, height: 180 });
  await seedStableNote(page, { id: "visual-images-right", x: 700, y: 0, width: 160, height: 180 });
  await savedAfterEdit(page);
  // The first-use hint hides itself after six seconds: whether a capture caught it would
  // depend on how fast the run got there, not on the state being reviewed.
  await page.evaluate(() => window.localStorage.setItem("remo.canvas.hint", "seen"));
  await openBoard(page, account.slug, { template: "empty" });
  const png = await makePng(page);

  // The rail button, not the picker: the icon and its label are the entry point (§9.1).
  await expect(page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Image" })).toBeVisible();
  await capture(page, page.locator(".tool-rail"), "image-rail");
  await setTheme(page, "dark");
  await capture(page, page.locator(".tool-rail"), "image-rail-dark");
  await setTheme(page, "light");

  // The drop frame covers the canvas and names the count (§9.2). The transfer is never
  // released here, so the frame stays until the explicit leave.
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "drop.png", { type: "image/png" }));
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    const options = {
      dataTransfer: transfer,
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    window.dispatchEvent(new DragEvent("dragenter", options));
    window.dispatchEvent(new DragEvent("dragover", options));
  });
  await expect(page.locator(".image-drop")).toBeVisible();
  await capture(page, page.locator(".canvas-wrap"), "image-drop");
  await setTheme(page, "dark");
  await capture(page, page.locator(".canvas-wrap"), "image-drop-dark");
  await setTheme(page, "light");
  await page.evaluate(() => window.dispatchEvent(new DragEvent("dragleave", { bubbles: true })));
  await expect(page.locator(".image-drop")).toHaveCount(0);

  // The author's placeholder while the bytes travel (§9.3). The request is held at the
  // route so the state is captured rather than raced; the progress ring is masked
  // because its arc moves between frames.
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let continued: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    continued = resolve;
  });
  await page.route("**/api/boards/*/files", async (route) => {
    await gate;
    // `unroute` may already have handled the request: releasing and unregistering are
    // two steps, and the handler must not report that race as a test failure.
    await route.continue().catch(() => {});
    continued();
  });
  await uploadImage(page, png, "upload.png");
  const slot = page.locator(".image-slot");
  await expect(slot).toBeVisible();
  // The ring's arc and percentage move with the request; the slot itself is the state.
  const ring = page.locator(".image-slot .rm-ring");
  await capture(page, page.locator(".canvas-wrap"), "image-upload", [ring]);
  await setTheme(page, "dark");
  await capture(page, page.locator(".canvas-wrap"), "image-upload-dark", [ring]);
  await setTheme(page, "light");
  // The object appears when the document says so, then the painter asks for a variant;
  // a capture in between is a dominant-colour placeholder, not a picture.
  const variantLoaded = page.waitForResponse((response) =>
    /\/files\/[^/]+\/w(256|1024|2048)\?board=/.test(response.url()),
  );
  release();
  await settled;
  await page.unroute("**/api/boards/*/files");
  await expect(slot).toHaveCount(0, { timeout: 20_000 });
  await variantLoaded;
  await page.waitForTimeout(200);

  // The selected picture and its object bar (§9.5): Replace · Description · Open · More.
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __remo?: { selectedIds?: string[] } }).__remo?.selectedIds?.length ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  const bar = page.locator(".sticky-bar").filter({ has: page.getByRole("button", { name: "Replace" }) });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Description" })).toBeVisible();
  // Let the 2048 px variant decode, or the capture catches the dominant-colour placeholder.
  await page.waitForTimeout(500);
  await capture(page, page.locator(".canvas-wrap"), "image-selected");
  await setTheme(page, "dark");
  await capture(page, page.locator(".canvas-wrap"), "image-selected-dark");
  await setTheme(page, "light");

  // The viewer (§9.7): the picture, its size and the download action.
  await bar.getByRole("button", { name: "Open" }).click();
  const lightbox = page.locator(".rm-lightbox");
  await expect(lightbox).toBeVisible();
  await expect(lightbox.getByRole("heading", { name: "upload.png", exact: true })).toBeVisible();
  await expect(lightbox.getByRole("button", { name: "Download", exact: true })).toHaveText("Download");
  const picture = lightbox.locator(".image-lightbox-picture");
  await expect(picture).toBeVisible();
  // A visible `<img>` can still be empty: wait for the decoded w2048 bitmap.
  await expect
    .poll(() => picture.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  // `onLoad` fits the picture in a second render; a capture between the two is at 100 %.
  await page.waitForTimeout(300);
  // The viewer covers the page: the control that opened it can keep a focus ring, and the
  // account avatar's colour is per account, both showing through the scrim. The viewer's
  // picture is the subject; focus and avatars have their own scenarios.
  const noRing = await page.addStyleTag({
    content:
      "*:focus-visible { outline: none !important; } .account-button, .presence { visibility: hidden !important; }",
  });
  await capture(page, lightbox, "image-lightbox", [], false);
  await setTheme(page, "dark");
  await capture(page, lightbox, "image-lightbox-dark", [], false);
  await setTheme(page, "light");
  await noRing.evaluate((node) => node.remove());
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);

  // The room is untouched by the captures: one image object, no placeholder left behind.
  const images = await page.evaluate(() =>
    (window as unknown as { __remo?: { widgets?: Array<{ type: string }> } }).__remo?.widgets?.filter(
      (widget) => widget.type === "image",
    ).length ?? 0,
  );
  expect(images).toBe(1);
  expect(account.boardId).toBeTruthy();
});

/**
 * The organisation's storage tab (§9.8). It exists only when plans are enabled
 * (`REMO_BILLING=on`), so the visual gate skips it in an ordinary self-host run; the
 * baseline is produced by a billing run, which is also the installation that shows the
 * quota bar. `pnpm baselines` covers the image states above.
 */
test("the storage tab shows the organisation's pictures", async ({ page }) => {
  test.skip(process.env.E2E_BILLING !== "1", "the storage tab needs REMO_BILLING=on");
  test.setTimeout(75_000);
  const title = "visual-storage board";
  const account = await freshBoard(page, "visual-storage", { template: "empty", title });
  // Publish the initial empty-room cover first. The worker throttles subsequent
  // renders; uploading before its first pass used to count different cover sizes.
  const boardPath = `/api/boards/${account.boardId}`;
  const coverPath = `${boardPath}/cover`;
  await expect.poll(async () => (await page.request.get(coverPath)).status(), {
    timeout: 47_000, intervals: [500, 1000, 2000],
  }).toBe(200);
  const cover = await page.request.get(coverPath);
  expect(cover.headers()["content-type"]).toBe("image/webp");
  const coverBytes = (await cover.body()).length;
  expect(coverBytes).toBeGreaterThan(0);
  const png = await makePng(page, 600, 400);
  const uploaded = page.waitForResponse(response =>
    new URL(response.url()).pathname === `${boardPath}/files` && response.request().method() === "POST");
  await uploadImage(page, png, "stored.png");
  const receipt = await uploaded;
  expect(receipt.status()).toBe(201);
  const { file } = await receipt.json() as {file: {variants: Record<string, {bytes: number}>}};
  const variants = Object.values(file.variants);
  expect(variants.length).toBeGreaterThan(0);
  const expectedBytes = variants.reduce((bytes, variant) => bytes + variant.bytes, png.length + coverBytes);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __remo?: { widgets?: Array<{ type: string }> } }).__remo?.widgets?.filter(
          (widget) => widget.type === "image",
        ).length ?? 0,
      ),
    )
    .toBe(1);

  await page.getByRole("button", { name: /^Account and interface/ }).click();
  await page.getByRole("button", { name: "Organisation and people" }).click();
  await expect(page.locator(".org-dialog")).toBeVisible();
  const storage = page.getByRole("tab", { name: "Storage" });
  await expect(storage).toBeVisible();
  const ranking = page.waitForResponse(response =>
    new URL(response.url()).pathname === `/api/orgs/${account.orgId}/storage` && response.request().method() === "GET");
  await storage.click();
  const rankingResponse = await ranking;
  expect(rankingResponse.status()).toBe(200);
  expect(await rankingResponse.json()).toMatchObject({
    usedBytes: expectedBytes, rooms: [{boardId: account.boardId, title, bytes: expectedBytes}],
  });
  const panel = page.locator(".storage-panel");
  const row = panel.getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("link", {name: title, exact: true})).toHaveAttribute("href", `/r/${account.slug}`);
  const displayed = new Intl.NumberFormat("en-GB", {
    style: "unit", unit: "kilobyte", maximumFractionDigits: 1,
  }).format(expectedBytes / 1024);
  await expect(row.locator(".storage-room-bytes")).toHaveText(displayed);
  await expect(panel.locator(".storage-summary")).toHaveText(`Used ${displayed}, no limit`);
  // The footer names the account, and every scenario registers a fresh one. The whole
  // footer is masked, not just the email: a mask's own width follows its text.
  const foot = page.locator(".org-foot");
  const dialog = page.locator(".org-dialog");
  await expect(dialog).toBeInViewport({ratio: 1});
  const bounds = await dialog.boundingBox();
  await capture(page, dialog, "image-storage", [foot]);
  await setTheme(page, "dark");
  expect(await dialog.boundingBox()).toEqual(bounds);
  await capture(page, dialog, "image-storage-dark", [foot]);
});

/* ------------------------------------------------------------- ink on paper --- */

/**
 * The owner's room after ADR-273: a caption saved with the old grey and a kanban with
 * lanes, in both themes.
 *
 * The raster is the same scene on purpose. The pair is what proves the rule: the caption
 * turns from ink to paper because its surface changed, while the board's light-green
 * ground keeps ink and its grid stays a hairline.
 */
test("ink: the owner's room reads in both themes", async ({ page }) => {
  const account = await register(page, "visual-ink-room");
  await openBoard(page, account.slug, {
    lang: "ru",
    template: "product-roadmap-basic-prefilled",
  });
  await page.waitForFunction(
    () =>
      (window as unknown as { __remo?: { widgets?: Array<{ type: string }> } }).__remo?.widgets?.some(
        (widget) => widget.type === "text",
      ) ?? false,
  );
  await capture(page, page.locator(".app"), "ink-room-light");
  await setTheme(page, "dark");
  await capture(page, page.locator(".app"), "ink-room-dark");
});

/** Where a widget's centre is on screen, for a click that selects it. */
async function widgetCentre(page: Page, id: string) {
  return page.evaluate((wanted) => {
    const probe = (window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        widgets: Array<{ id: string; x: number; y: number }>;
      };
    }).__remo;
    const widget = probe.widgets.find((entry) => entry.id === wanted)!;
    const rect = document.querySelector<HTMLCanvasElement>(".layer.overlay")!.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (widget.x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (widget.y - probe.camera.y) * probe.camera.zoom,
    };
  }, id);
}

/** Decode the downloaded file in a blank page so a fractional last row can only reveal white. */
async function exportRoom(
  page: Page,
  testInfo: { outputPath: (name: string) => string },
  name: string,
  dimensions: [number, number],
  filename = `${name}.png`,
): Promise<void> {
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  await expect(page.locator(".export-dialog")).toBeVisible();
  await page.locator(".export-dialog .export-scopes .export-choice", { hasText: "Whole room" }).click();
  const pdf = filename.endsWith(".pdf");
  if (pdf) await page.locator(".export-dialog .export-choice", { hasText: "PDF" }).click();
  const download = page.waitForEvent("download");
  await page.locator(".export-sheet").getByRole("button", { name: pdf ? "Download PDF" : "Download PNG", exact: true }).click();
  const exportFile = await download;
  const file = testInfo.outputPath(filename);
  await exportFile.saveAs(file);
  await expect(page.locator(".export-status.done")).toBeVisible({ timeout: 20_000 });
  const sheet = page.getByRole("dialog").filter({ has: page.locator(".export-dialog") });
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
  const bytes = await readFile(file);
  let pictureBytes = bytes;
  if (pdf) {
    expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
    expect(bytes.includes("/Count 1")).toBe(true);
    // The exporter embeds the canvas as a JPEG. Decode that picture in Chromium.
    const image = bytes.indexOf("/Subtype /Image");
    expect(image).toBeGreaterThan(0);
    const stream = bytes.indexOf("\nstream\n", image);
    const length = Number(bytes.subarray(image, stream).toString().match(/\/Length (\d+)/)?.[1]);
    expect(length).toBeGreaterThan(0);
    pictureBytes = bytes.subarray(stream + 8, stream + 8 + length);
  } else {
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }
  const preview = await page.context().newPage();
  try {
    await preview.setContent('<!doctype html><style>html,body{margin:0;background:white}img{display:block;max-width:1200px;height:auto}</style><img alt="Exported room">');
    const picture = preview.getByRole("img", { name: "Exported room" });
    const naturalSize = await picture.evaluate(async (image: HTMLImageElement, { mime, data }) => {
      image.src = `data:${mime};base64,${data}`;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, { mime: pdf ? "image/jpeg" : "image/png", data: pictureBytes.toString("base64") });
    expect(naturalSize).toEqual(dimensions);
    await capture(preview, picture, name, [], false);
  } finally {
    await preview.close();
  }
}

/**
 * Every kind of content ink on one board: a frame with a table, stickies of four fills and
 * a caption whose stored colour is the old grey. Both themes and both exports.
 *
 * The scene is built through the same commands the product uses, so it is also the
 * document the painters and the export read — no fixture paints its own colours.
 */
test("ink: a frame, a table, stickies and a caption are the same in the export", async ({
  page,
}, testInfo) => {
  const account = await register(page, "visual-ink-objects");
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: -520,
    y: 40,
    width: 880,
    height: 520,
    title: "Section",
  });
  await seedObject(page, account.boardId, {
    type: "text",
    x: -60,
    y: -560,
    width: 560,
    height: 96,
    content: "Roadmap",
    style: { color: "#58534e", fontSize: 44 },
  });
  await openBoard(page, account.slug, { template: "empty" });

  // Every note gets an id of its choosing: its tilt is a hash of the id (ADR-265 §3.2),
  // and a created one has a random id, so the same scene would photograph differently
  // on every run.
  await seedStableNote(page, { id: "ink-inside", x: -700, y: -90, text: "Inside", parentId: frameId });
  await seedStableNote(page, { id: "ink-second", x: -380, y: -90, text: "Second", parentId: frameId });
  const notes: Array<[string, number, number, string]> = [
    ["ink-yellow", 420, -170, "#f4e0a8"],
    ["ink-orange", 660, -170, "#ffdcc6"],
    ["ink-blue", 420, 150, "#cddff8"],
    ["ink-green", 660, 150, "#c8e8d4"],
  ];
  for (const [id, x, y, fillColor] of notes) {
    await seedStableNote(page, { id, x, y, text: id.replace("ink-", ""), style: { fillColor } });
  }

  // The frame becomes a table: headers and the grid are content ink too.
  const centre = await widgetCentre(page, frameId);
  await page.mouse.click(centre.x, centre.y);
  await ensureProperties(page);
  const panel = page.locator(".section-panel");
  await panel.getByRole("radio", { name: "Table", exact: true }).click();
  await applyDefaultTableLayout(page);
  // The panel is not part of the picture: hide it, then fit the whole board.
  await page.getByRole("button", { name: "Hide the panel", exact: true }).click();
  await expect(page.locator(".app")).toHaveClass(/no-inspector/);
  // Nothing selected, so Fit frames the room and not one object. A table cell may own
  // the first Escape (ADR-204); repeat until the object selection is empty.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    const left = await page.evaluate(
      () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds.length,
    );
    if (left === 0) break;
  }
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([]);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });

  await capture(page, page.locator(".app"), "ink-objects-light");
  await exportRoom(page, testInfo, "ink-objects-export-light", [3498, 1797]);

  await setTheme(page, "dark");
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await capture(page, page.locator(".app"), "ink-objects-dark");
  await exportRoom(page, testInfo, "ink-objects-export-dark", [3498, 1797]);
});

/**
 * Rotation: the canvas and its PNG/PDF picture (ADR-271, T18).
 *
 * One shape and one sticky, both turned −12°, joined by a line. The export is the same
 * painter, so the two files must show the same angle; the connector meets the turned
 * outline rather than the corner of the described box.
 */
test("rotation: the canvas and its export draw the same turned objects", async ({
  page,
}, testInfo) => {
  const account = await freshBoard(page, "visual-rotation", { template: "empty" });
  const shapeId = await seedObject(page, account.boardId, {
    type: "shape",
    x: -160,
    y: 0,
    width: 200,
    height: 120,
    content: "Проверка",
    rotation: -12,
  });
  // A fixed id: the sticky's paper tilt is a hash of it, and this picture is compared
  // byte for byte (ADR-265 §3.2).
  const noteId = await seedStableNote(page, {
    id: "rotation-idea",
    x: 160,
    y: 0,
    width: 160,
    height: 180,
    text: "Идея",
    rotation: -12,
  });
  await seedConnector(page, account.boardId, shapeId, noteId);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await calmMotion(page);
  // Nothing selected: the reference is the content, not the handles.
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([]);

  await capture(page, page.locator(".app"), "rotation");
  await exportRoom(page, testInfo, "rotation-export", [1151, 515]);
});

/**
 * The command search (ADR-266 §1.2, T7).
 *
 * The `cmdk` state of the room-header artboard: the paper sheet, the ink outline, the
 * hard shadow, the search row with the Esc chip and the rows of "title / where … key".
 * A query with several matches photographs the list, not an empty box; the rows come
 * from the registry, so the picture changes only when a command changes.
 */
test("the command search keeps its artboard shape", async ({ page }) => {
  await freshBoard(page, "visual-command-search");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.keyboard.press("Meta+k");
  await expect(page.getByRole("dialog", { name: "Command search" })).toBeVisible();
  await page.getByRole("combobox").fill("e");
  await expect(page.getByRole("option").first()).toBeVisible();

  await capture(page, page.locator(".rm-command"), "command-search");
});

test("T322 selection surfaces fit desktop and phone in both themes", async ({ page }) => {
  test.setTimeout(120_000);
  const account = await freshBoard(page, "visual-selection-t322", { template: "empty" });
  const app = page.locator(".app");
  const fit = page.getByRole("button", { name: "Fit", exact: true });
  const matrix = [
    { width: 1440, theme: "light" },
    { width: 1440, theme: "dark" },
    { width: 390, theme: "light" },
    { width: 390, theme: "dark" },
  ] as const;
  const view = async (width: number, theme: "light" | "dark") => {
    await page.setViewportSize({ width, height: 900 });
    await setTheme(page, theme);
    await fit.click();
    await calmMotion(page);
  };
  await seedObject(page, account.boardId, {
    type: "shape", x: 0, y: 0, width: 210, height: 110, rotation: -12, content: "Plan",
  });
  await expect.poll(() => page.evaluate(() => window.__remo.widgets.some(w => w.type === "shape"))).toBe(true);
  for (const { width, theme } of matrix) {
    await view(width, theme);
    const p = clientPoint(await canvasView(page), { x: 0, y: 0 });
    if (width === 1440) {
      const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
      for (let i = 0; i < 5; i += 1) await zoomOut.click();
      await page.mouse.click(p.x, p.y);
      const bar = page.getByRole("toolbar", { name: "Object properties" });
      await expect(bar).toBeVisible();
      await expect(bar.locator("[data-object-menu]")).toBeVisible();
      await capture(page, app, `t322-rotation-${width}-${theme}`);
    }
    await page.mouse.click(p.x, p.y, { button: "right" });
    const menu = page.getByRole("menu", { name: "Shape", exact: true });
    const text = menu.getByRole("menuitem", { name: "Text", exact: true });
    await text.focus();
    await page.keyboard.press("ArrowRight");
    const submenu = page.getByRole("menu", { name: "Text", exact: true });
    await expect(submenu.getByRole("menuitem", { name: "Text size", exact: true })).toBeFocused();
    expect(await surfaceViolations(page, "selection menu", ".context-menu")).toEqual([]);
    if (width === 390) await expect(menu).toBeHidden();
    await capture(page, app, `t322-menu-${width}-${theme}`);
    if (width === 390) {
      const back = submenu.getByRole("button", { name: "Back to previous menu", exact: true });
      await expect(back.locator("svg path")).toHaveCount(1);
      await back.click();
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(text).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }

  const tableRoom = await freshBoard(page, "visual-table-t322", { template: "empty" });
  const frameId = await seedObject(page, tableRoom.boardId, {
    type: "frame", x: 0, y: 0, width: 560, height: 330, title: "Plan",
  });
  await expect.poll(() => page.evaluate(id => window.__remo.widgets.some(w => w.id === id), frameId)).toBe(true);
  const section = clientPoint(await canvasView(page), { x: 0, y: -140 });
  await page.mouse.click(section.x, section.y);
  await page.keyboard.press("Alt+Enter");
  await openFold(page, "More settings");
  await page.getByRole("radio", { name: "Table", exact: true }).click();
  const layoutPrompt = page.locator(".section-layout-card");
  if (await layoutPrompt.isVisible()) await applyDefaultTableLayout(page);
  const heading = page.getByRole("button", { name: "Columns: Column 1", exact: true });
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "Hide the panel" }).click();
  for (const { width, theme } of matrix) {
    await view(width, theme);
    await expect(heading).toBeVisible();
    await heading.press("Shift+F10");
    const size = page.getByRole("menuitem", { name: "Size…", exact: true });
    await expect(size).toBeVisible();
    await capture(page, app, `t322-table-${width}-${theme}`);
    await size.click();
    const popover = page.locator(".axis-size-portal .rm-popover");
    await expect(popover).toBeFocused();
    expect(await surfaceViolations(page, "axis size", ".axis-size-portal .rm-popover")).toEqual([]);
    await capture(page, app, `t322-table-size-${width}-${theme}`);
    await page.keyboard.press("Escape");
    await expect(heading).toBeFocused();
    await page.keyboard.press("Escape");
  }

  await freshBoard(page, "visual-kanban-t322");
  for (const { width, theme } of matrix) {
    await view(width, theme);
    const card = await page.evaluate(() => window.__remo.layouts.flatMap(layout => layout.placements)[0]);
    let p = clientPoint(await canvasView(page), card);
    if (width === 390) {
      // Centre the occupied cell before zooming so the phone comparison shows its controls.
      await page.mouse.move(p.x, p.y);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(220, 410, { steps: 4 });
      await page.mouse.up({ button: "middle" });
      await page.keyboard.down("Control");
      for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, -50);
      await page.keyboard.up("Control");
      await expect.poll(() => page.evaluate(() => window.__remo.camera.zoom)).toBeGreaterThanOrEqual(0.6);
      p = clientPoint(await canvasView(page), card);
    }
    await page.mouse.move(p.x, p.y);
    const add = page.getByRole("button", { name: "Add card in Backlog, Product", exact: true });
    await expect(add).toBeVisible();
    if (width === 390) {
      const target = await add.boundingBox();
      expect(target?.width).toBeGreaterThanOrEqual(32);
      expect(target?.height).toBeGreaterThanOrEqual(32);
    }
    expect(await add.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await capture(page, app, `t322-kanban-${width}-${theme}`);
  }
});

test("a section shows its answers beside a one-sided note", async ({ page }) => {
  const account = await freshBoard(page, "visual-answers", { template: "empty" });
  const frameId = await seedObject(page, account.boardId, {
    type: "frame",
    x: 400,
    y: 300,
    width: 640,
    height: 360,
    title: "Review",
  });
  const answerId = await seedStableNote(page, {
    id: "visual-answer-note",
    x: 300,
    y: 300,
    width: 160,
    height: 180,
    parentId: frameId,
    text: "Question",
  });
  await seedStableNote(page, {
    id: "visual-plain-note",
    x: 510,
    y: 300,
    width: 160,
    height: 180,
    parentId: frameId,
    text: "No back side",
  });
  const back = await page.request.post(`/api/boards/${account.boardId}/commands`, {
    headers: { "Idempotency-Key": `visual-answers-${Date.now()}` },
    data: { command: "board.item.update", input: { id: answerId, patch: { back: "Answer" } } },
  });
  expect(back.ok(), await back.text()).toBeTruthy();

  await page.reload();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.waitForTimeout(500);

  const frame = await page.evaluate((id) => {
    const probe = (window as unknown as {
      __remo: { widgets: Array<{ id: string; x: number; y: number; height: number }> };
    }).__remo;
    return probe.widgets.find((widget) => widget.id === id)!;
  }, frameId);
  const point = await page.evaluate(({ x, y }) => {
    const probe = (window as unknown as {
      __remo: { camera: { x: number; y: number; zoom: number } };
    }).__remo;
    const canvas = document.querySelector<HTMLCanvasElement>(".layer.overlay")!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (x - probe.camera.x) * probe.camera.zoom,
      y: rect.top + rect.height / 2 + (y - probe.camera.y) * probe.camera.zoom,
    };
  }, { x: frame.x, y: frame.y - frame.height / 2 + 24 });
  await page.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __remo: { selectedIds: string[] } }).__remo.selectedIds,
      ),
    )
    .toEqual([frameId]);
  await page
    .locator(".section-answers-bar")
    .getByRole("button", { name: "Show answers to everyone" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as { __remo: { widgets: Array<{ id: string; side?: string }> } })
            .__remo.widgets.find((widget) => widget.id === id)?.side ?? "front",
        answerId,
      ),
    )
    .toBe("back");
  await page.waitForTimeout(400);

  await capture(page, page.locator(".app"), "answers");
});
