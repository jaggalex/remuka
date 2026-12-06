/**
 * Deck UI acceptance capture (ADR-337, BUILD-BRIEF §16/§19).
 *
 * This file is not part of the ordinary gate. It runs only when `DECK_ACCEPTANCE=1` and
 * writes the app half of the comparison into `acceptance/deck-ui/app/`; the Figma half
 * arrives after the owner reconnects the plugin. `acceptance/deck-ui/capture.mjs` is the
 * supported entry point.
 *
 * Every shot is a real page at an exact viewport and device pixel ratio. The fixture
 * builds the rooms through the UI and public commands, then the capture pass hides dev
 * chrome, waits for fonts, stops animation and fixes the clock.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import {
  type AcceptanceFixture,
  buildAcceptanceFixture,
  type DeckFormat,
  type DeckLocale,
  type DeckTheme,
  type RoomInfo,
} from "../acceptance/deck-ui/fixture";
import {
  closeDeckPanel,
  ensureProperties,
  freshBoard,
  openBoardMenu,
  openDeckPanel,
  PASSWORD,
  setAccountLanguage,
} from "../e2e/helpers";

const ENABLED = process.env.DECK_ACCEPTANCE === "1";
test.skip(!ENABLED, "Deck UI acceptance: run `node acceptance/deck-ui/capture.mjs`.");

const FIXED_TIME = new Date("2026-12-06T12:00:00.000Z");
const APP_DIR = join(process.cwd(), "acceptance", "deck-ui", "app");
const MANIFEST = join(process.cwd(), "acceptance", "deck-ui", "manifest.json");

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;
const DPRS = [1, 2] as const;

interface Entry {
  state: string;
  viewport: string;
  dpr: number;
  locale: DeckLocale;
  theme: DeckTheme;
  format: DeckFormat;
  figmaNodeId: string | null;
  /** "panel" is an element shot of `.deck-panel`; "page" is the full viewport. */
  capture: "page" | "panel";
  /** Logical CSS size of the captured surface, e.g. "390x844" or "380x848". */
  appSize: string;
}

interface NodeMapFile {
  fileKey: string;
  widths: number[];
  nodes: Record<string, Record<string, string | null>>;
}

/**
 * Per-state, per-viewport ids live in `acceptance/deck-ui/figma-nodes.json`; the old
 * one-id-per-state table made every 1024/390 shot reuse the 1440 node. `null` is a
 * deliberate "no unambiguous frame"; a missing state or width throws instead of
 * silently guessing.
 */
const NODE_MAP: NodeMapFile = JSON.parse(
  readFileSync(join(process.cwd(), "acceptance", "deck-ui", "figma-nodes.json"), "utf8"),
);

function figmaNodeFor(state: string, width: number): string | null {
  const byWidth = NODE_MAP.nodes[state];
  if (!byWidth) throw new Error(`figma-nodes.json has no state "${state}"`);
  const key = String(width);
  if (!Object.prototype.hasOwnProperty.call(byWidth, key)) {
    throw new Error(`figma-nodes.json has no mapping for "${state}" at ${width}`);
  }
  return byWidth[key];
}

const NO_MOTION = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
    caret-color: transparent !important;
  }
  .dev-chrome, .debug-panel, [data-dev-chrome], #vite-error-overlay,
  .vite-error-overlay, vite-error-overlay { display: none !important; }
`;

const entries = new Map<string, Entry>();

function keyOf(entry: Pick<Entry, "state" | "viewport" | "dpr">): string {
  return `${entry.state}@${entry.viewport}@${entry.dpr}`;
}

function writeManifest(): void {
  mkdirSync(join(process.cwd(), "acceptance", "deck-ui"), { recursive: true });
  const ordered = [...entries.values()].sort(
    (a, b) =>
      a.state.localeCompare(b.state) ||
      Number.parseInt(a.viewport, 10) - Number.parseInt(b.viewport, 10) ||
      a.dpr - b.dpr,
  );
  writeFileSync(MANIFEST, `${JSON.stringify(ordered, null, 2)}\n`);
}

function meta(room: RoomInfo) {
  return { locale: room.locale, theme: room.theme, format: room.format };
}

async function prepare(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.addStyleTag({ content: NO_MOTION });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

const warnedPanelSizes = new Set<string>();

async function shot(
  page: Page,
  state: string,
  width: number,
  dpr: number,
  info: ReturnType<typeof meta>,
  options: { panel?: boolean; appSize?: string } = {},
): Promise<void> {
  await prepare(page);
  const height = VIEWPORTS.find((size) => size.width === width)!.height;
  const path = join(APP_DIR, `${state}@${width}@${dpr}.png`);
  let appSize = options.appSize ?? `${width}x${height}`;
  if (options.panel) {
    const panel = page.locator(".deck-panel");
    const box = await panel.boundingBox();
    if (!box) throw new Error(`${state}@${width}: the deck panel has no box to capture`);
    const measured = `${Math.round(box.width)}x${Math.round(box.height)}`;
    appSize = measured;
    // The Figma 390 frames are full-height sheets (390x844). Capture the panel element
    // so the 52 px room header is not counted; if the product still lays the panel
    // under that header, record the real size and warn instead of faking 844.
    if (width === 390 && measured !== `390x${height}` && !warnedPanelSizes.has(measured)) {
      warnedPanelSizes.add(measured);
      console.warn(
        `[deck-acceptance] 390 deck panel is ${measured}, not 390x${height}: ` +
          "capturing the real sheet; the room header is excluded by the element shot",
      );
    }
    await panel.screenshot({ path, animations: "disabled" });
  } else {
    await page.screenshot({ path, animations: "disabled" });
  }
  const entry: Entry = {
    state,
    viewport: `${width}x${height}`,
    dpr,
    ...info,
    figmaNodeId: figmaNodeFor(state, width),
    capture: options.panel ? "panel" : "page",
    appSize,
  };
  entries.set(keyOf(entry), entry);
  writeManifest();
}

async function goRoom(
  page: Page,
  appOrigin: string,
  room: RoomInfo,
  user?: string,
  editable = true,
): Promise<void> {
  await page.addInitScript((value: string) => {
    try {
      window.localStorage.setItem("remo.lang", value);
    } catch {
      /* storage can be refused; the query below still carries the language */
    }
  }, room.locale);
  await setAccountLanguage(page, room.locale);
  const who = user ? `&user=${encodeURIComponent(user)}` : "";
  await page.goto(`${appOrigin}/r/${encodeURIComponent(room.slug)}?lang=${room.locale}${who}`);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
  await page.waitForFunction(() => Boolean((window as unknown as { __remo?: unknown }).__remo));
  // The access answer lands after the document; until it does the room paints its
  // view-only chrome. Waiting for the tool makes the shot deterministic.
  const sticky = page.getByRole("button", { name: /^(?:Sticky note|Стикер)$/ });
  await expect(sticky).toBeVisible();
  if (editable) await expect(sticky).toBeEnabled();
  else await expect(sticky).toBeDisabled();
}

async function loginViewer(
  browser: Browser,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: fixture.appOrigin,
    storageState: undefined,
    viewport: { width, height: VIEWPORTS.find((size) => size.width === width)!.height },
    deviceScaleFactor: dpr,
    locale: "en-US",
  });
  const response = await context.request.post("/api/auth/login", {
    data: { email: fixture.viewer.email, password: PASSWORD },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const page = await context.newPage();
  await page.clock.setFixedTime(FIXED_TIME);
  return { context, page };
}

async function closeInspector(page: Page): Promise<void> {
  const inspector = page.locator("aside.inspector");
  if (!(await inspector.isVisible().catch(() => false))) return;
  await inspector
    .getByRole("button", { name: /^(?:Hide the panel|Скрыть панель)$/ })
    .click();
  await expect(inspector).toBeHidden();
}

/**
 * Return the panel to its neutral view before the next state: no open theme disclosure,
 * no check block, no card menu and the list scrolled to the top. Every later state starts
 * from here, so `panel-check` cannot leak into `gallery`/`sorter-drag` (REPORT §10.1–2).
 */
async function resetPanelView(page: Page): Promise<void> {
  const panel = page.locator(".deck-panel");
  await expect(panel.locator(".deck-card-menu")).toHaveCount(0);
  await expect(panel.locator(".deck-theme details")).toHaveJSProperty("open", false);
  await expect(panel.locator(".deck-check, .deck-notice.is-success")).toHaveCount(0);
  const scroll = panel.locator(".deck-scroll");
  if (await scroll.count()) {
    await scroll.evaluate((element) => {
      (element as HTMLElement).scrollTop = 0;
    });
  }
}

/** Close the check block through its own toggle; the checks themselves stay untouched. */
async function closeCheck(page: Page): Promise<void> {
  const panel = page.locator(".deck-panel");
  const check = panel.locator(".deck-controls button").filter({ hasText: /Check|Провер/ });
  if ((await panel.locator(".deck-check, .deck-notice.is-success").count()) === 0) return;
  await check.click();
  await expect(panel.locator(".deck-check, .deck-notice.is-success")).toHaveCount(0);
}

async function stageSlideNumber(stage: Locator): Promise<number> {
  const text = (await stage.locator(".deck-stage-count").innerText()).replace(/\s+/g, " ").trim();
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
  if (!match) throw new Error(`unexpected stage counter "${text}"`);
  return Number(match[1]);
}

async function settleFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/**
 * Walk the show to a slide number. The counter is the source of truth: the fixture has
 * one step per slide, but a table/quiz step would add presses without changing the
 * slide number, so counting "PageDown × n" is not good enough.
 */
async function goToStageSlide(page: Page, stage: Locator, target: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const current = await stageSlideNumber(stage);
    if (current === target) {
      await settleFrame(page);
      return;
    }
    if (current > target) {
      throw new Error(`the stage is already past slide ${target} (at ${current})`);
    }
    await page.keyboard.press("PageDown");
    await settleFrame(page);
  }
  throw new Error(`the stage did not reach slide ${target}`);
}

/** The presenter bar hides after 3 s idle; move the pointer so the bar is in the shot. */
async function settlePresenterBar(page: Page, stage: Locator): Promise<void> {
  await page.mouse.move(12, 12, { steps: 2 });
  const bar = stage.locator(".deck-stage-bar-wrap");
  if (await bar.count()) await expect(bar).not.toHaveClass(/is-idle/);
  await settleFrame(page);
}

async function panelPage(
  page: Page,
  fixture: AcceptanceFixture,
  room: RoomInfo,
): Promise<void> {
  await goRoom(page, fixture.appOrigin, room);
  // The properties sheet is remembered across rooms; on a phone it covers the rail
  // toggle, so it must go before the panel can be opened.
  await closeInspector(page);
  await openDeckPanel(page);
}

async function capturePanelSet(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.base;
  // The 390 frames are full-height sheets, so capture the panel element there and leave
  // the 52 px room header out of the raster. 1440/1024 keep the full viewport because
  // the comparison protocol crops the panel out of it.
  const panelMode = width === 390;
  await panelPage(page, fixture, room);
  let panel = page.locator(".deck-panel");
  await resetPanelView(page);
  await shot(page, "panel-list", width, dpr, meta(room), { panel: panelMode });

  await panel.locator(".deck-card .deck-card-title").first().click();
  await expect(panel.locator(".deck-card").first()).toHaveClass(/is-selected/);
  await shot(page, "sorter-selected", width, dpr, meta(room), { panel: panelMode });

  // Figma 165:49885/166:80965 are the expanded theme row in **Graphite**. Use the
  // Graphite variant room instead of recolouring the base room, then leave the room so
  // the open disclosure cannot leak into panel-check/gallery/sorter-drag (REPORT §10.3).
  const graphite = fixture.rooms.graphite;
  await panelPage(page, fixture, graphite);
  panel = page.locator(".deck-panel");
  const details = panel.locator(".deck-theme details");
  await expect(details).toHaveJSProperty("open", false);
  await panel.locator(".deck-theme details > summary").click();
  await expect(panel.locator(".deck-swatches")).toBeVisible();
  await expect(details).toHaveJSProperty("open", true);
  await expect(panel.locator(".deck-swatches .is-selected")).toHaveAttribute(
    "aria-label",
    /Графит|Graphite/,
  );
  await shot(page, "panel-theme", width, dpr, meta(graphite), { panel: panelMode });

  // A full navigation back to the base room drops the Graphite panel state; assert the
  // neutral view before the check block so the disclosure cannot follow us.
  await panelPage(page, fixture, room);
  panel = page.locator(".deck-panel");
  await resetPanelView(page);
  const check = panel.locator(".deck-controls button").filter({ hasText: /Check|Провер/ });
  await check.click();
  await expect(panel.locator(".deck-check, .deck-notice.is-success")).toBeVisible();
  await shot(page, "panel-check", width, dpr, meta(room), { panel: panelMode });
  await closeCheck(page);
  await resetPanelView(page);

  await panel.locator(".deck-foot-main button").first().click();
  const gallery = page.locator(".deck-gallery");
  await expect(gallery).toBeVisible();
  await shot(page, "gallery", width, dpr, meta(room));
  await gallery.getByRole("button", { name: /^(?:Close|Закрыть)$/ }).click();
  await expect(gallery).toHaveCount(0);
  await resetPanelView(page);

  // A deterministic HTML5 drag on card 2, with card 3 as the insertion point. The
  // native drag image is not part of a page screenshot, but the card's dragging style
  // and the 3 px drop indicator are; the theme and check are closed above, so the shot
  // now shows only the sorter (REPORT §10.1).
  const cards = panel.locator(".deck-list .deck-card");
  await expect(cards).toHaveCount(8);
  await cards.nth(1).scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const source = document.querySelectorAll<HTMLElement>(
      ".deck-panel .deck-list .deck-card",
    )[1];
    const grip = source?.querySelector<HTMLElement>(".deck-card-grip");
    if (!grip) throw new Error("card 2 has no drag grip");
    grip.dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer(),
      }),
    );
  });
  await expect(cards.nth(1)).toHaveClass(/is-dragging/);
  await page.evaluate(() => {
    const target = document.querySelectorAll<HTMLElement>(
      ".deck-panel .deck-list .deck-card",
    )[2];
    if (!target) throw new Error("card 3 is missing");
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        clientY: rect.top + 4,
        dataTransfer: new DataTransfer(),
      }),
    );
  });
  await expect(cards.nth(2)).toHaveClass(/is-drop-before/);
  await shot(page, "sorter-drag", width, dpr, meta(room), { panel: panelMode });

  await page.evaluate(() => {
    document
      .querySelectorAll<HTMLElement>(".deck-panel .deck-list .deck-card")[1]
      ?.querySelector<HTMLElement>(".deck-card-grip")
      ?.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
  });
  await expect(panel.locator(".deck-card.is-dragging")).toHaveCount(0);
  await expect(panel.locator(".deck-card.is-drop-before, .deck-card.is-drop-after")).toHaveCount(0);
  await closeDeckPanel(page);
}

async function captureEmpty(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.empty;
  await panelPage(page, fixture, room);
  await expect(page.locator(".deck-empty")).toBeVisible();
  await shot(page, "panel-empty", width, dpr, meta(room), { panel: width === 390 });
  await closeDeckPanel(page);
}

async function captureOffFormat(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.offFormat;
  await panelPage(page, fixture, room);
  await expect(page.locator(".deck-card .deck-card-badges")).toContainText(/Off-format|Не по формату/);
  await shot(page, "sorter-off-format", width, dpr, meta(room), { panel: width === 390 });
  await closeDeckPanel(page);
}

async function captureInspector(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.base;
  await panelPage(page, fixture, room);
  await page.locator(".deck-card .deck-card-title").first().click();
  await closeDeckPanel(page);
  await ensureProperties(page);
  await expect(page.locator(".deck-inspector")).toBeVisible();
  await shot(page, "inspector", width, dpr, meta(room));
  await page.keyboard.press("Escape");
}

async function captureStage(
  page: Page,
  fixture: AcceptanceFixture,
  viewer: Page,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.base;
  await goRoom(viewer, fixture.appOrigin, room, "Зритель", false);
  await panelPage(page, fixture, room);
  await page.locator(".deck-foot-main button").nth(1).click();
  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();
  // Figma 167:2796/167:2772 and the other stage frames show slide 3, so walk the live
  // show to 3 before the presenter and audience shots. The fixture has one step per
  // slide, but the counter is used rather than "PageDown x 2" so a multi-step table or
  // quiz cannot silently shift the captured slide.
  await goToStageSlide(page, stage, 3);
  await expect(stage.locator(".deck-stage-count")).toHaveText(/^3 \/ 8$/);
  await settlePresenterBar(page, stage);
  await shot(page, "stage-presenter", width, dpr, meta(room));

  const join = viewer.locator(".present-join");
  await expect(join).toBeVisible({ timeout: 15_000 });
  await join.getByRole("button", { name: /Watch|Смотреть/ }).click();
  const audience = viewer.locator(".deck-stage.is-audience");
  await expect(audience).toBeVisible();
  await expect(audience.locator(".deck-stage-sr")).toHaveText(/3\s*(?:из|\/)\s*8/);
  await shot(viewer, "stage-audience", width, dpr, meta(room));

  if (width !== 390) {
    // The notes window is a separate surface, not one of the Figma stage frames. Slide 4
    // is the fixture slide that actually has notes; capture those rather than an empty
    // notes window on 3.
    await goToStageSlide(page, stage, 4);
    await settlePresenterBar(page, stage);
    const popupPromise = page.waitForEvent("popup");
    await stage.getByRole("button", { name: /Notes|Заметки/ }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded");
    await popup.clock.setFixedTime(FIXED_TIME);
    // The notes window is its own 900×700 surface (BUILD-BRIEF §13), not the app viewport.
    await popup.setViewportSize({ width: 900, height: 700 });
    await expect(popup.locator("[data-deck-notes='1']")).toHaveCount(1);
    await expect(popup.locator("#notes")).toContainText(/Дать 30 секунд|Give each step/);
    await shot(popup, "notes", width, dpr, meta(room), { appSize: "900x700" });
    await popup.close();
  }

  // 8/8 is the last-slide state (168:731); it stays 8/8 even though the stage shots moved
  // to slide 3.
  await goToStageSlide(page, stage, 8);
  await expect(stage.locator(".deck-stage-count")).toHaveText(/^8 \/ 8$/);
  await expect(stage.locator(".deck-stage-hint")).toContainText(/Last slide|Последний слайд/);
  await settlePresenterBar(page, stage);
  await shot(page, "stage-last", width, dpr, meta(room));

  await page.keyboard.press("Escape");
  await expect(page.locator(".deck-stage")).toHaveCount(0);
  await viewer.keyboard.press("Escape");
  await expect(viewer.locator(".deck-stage")).toHaveCount(0);
}

async function capturePdf(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.base;
  await panelPage(page, fixture, room);
  await page.locator(".deck-controls button").filter({ hasText: /PDF/ }).click();
  const dialog = page.locator(".export-dialog");
  await expect(dialog).toBeVisible();
  const plan = dialog.locator(".plan-notice");
  const blocked = (await plan.count()) > 0 && (await plan.isVisible());
  await shot(page, blocked ? "pdf-no-plan" : "pdf-ready", width, dpr, meta(room));
  if (!blocked) {
    const download = page.waitForEvent("download", { timeout: 30_000 }).catch(() => null);
    await dialog.getByRole("button", { name: /Download PDF|Скачать PDF/ }).click();
    let running = false;
    try {
      // The deck progress body replaces the format/scope body; it is not the old
      // generic .export-status.running row.
      await expect(dialog.locator(".export-deck-progress")).toBeVisible({ timeout: 2_000 });
      running = true;
    } catch {
      running = false;
    }
    if (running) await shot(page, "pdf-progress", width, dpr, meta(room));
    await download;
  }
  await page
    .locator(".rm-dialog")
    .filter({ has: page.locator(".export-dialog") })
    .getByRole("button", { name: /^(?:Close|Закрыть)$/ })
    .click();
  await expect(dialog).toHaveCount(0);
}

async function capturePdfNoSlides(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const room = fixture.rooms.empty;
  await goRoom(page, fixture.appOrigin, room);
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^(?:Export|Экспорт)/ }).click();
  const dialog = page.locator(".export-dialog");
  await expect(dialog).toBeVisible();
  const deckScope = dialog.getByRole("radio", { name: /Deck|Колода/ });
  // A zero-slide deck can still be chosen; the action is what is disabled, and the
  // dialog must explain why instead of falling back to PNG.
  await deckScope.click();
  await expect(deckScope).toHaveAttribute("aria-checked", "true");
  await expect(dialog.locator(".export-deck-notice")).toContainText(
    /В колоде нет слайдов|The deck has no slides/,
  );
  await expect(
    dialog.getByRole("button", { name: /Скачать PDF|Download PDF/ }),
  ).toBeDisabled();
  await shot(page, "pdf-no-slides", width, dpr, meta(room));
  await page
    .locator(".rm-dialog")
    .filter({ has: page.locator(".export-dialog") })
    .getByRole("button", { name: /^(?:Close|Закрыть)$/ })
    .click();
  await expect(dialog).toHaveCount(0);
}

async function captureVariants(
  page: Page,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const variants = [
    ["graphite", fixture.rooms.graphite, "panel-list-graphite", "stage-presenter-graphite"],
    ["4:3", fixture.rooms.fourThree, "panel-list-4x3", "stage-presenter-4x3"],
    ["en", fixture.rooms.en, "panel-list-en", "stage-presenter-en"],
  ] as const;
  for (const [variant, room, panelState, stageState] of variants) {
    await panelPage(page, fixture, room);
    await shot(page, panelState, width, dpr, meta(room), { panel: width === 390 });
    await page.locator(".deck-foot-main button").nth(1).click();
    const stage = page.locator(".deck-stage.is-presenter");
    await expect(stage).toBeVisible();
    // The Figma 4:3 frames disagree: 1440 shows two columns, 1024 shows the title.
    // Match the frame that will be compared, so the layout itself can be judged.
    const target = variant === "4:3" ? (width === 1440 ? 5 : width === 1024 ? 1 : 3) : 3;
    await goToStageSlide(page, stage, target);
    await expect(stage.locator(".deck-stage-count")).toHaveText(
      new RegExp(`^${target} \\/ 8$`),
    );
    await settlePresenterBar(page, stage);
    await shot(page, stageState, width, dpr, meta(room));
    await page.keyboard.press("Escape");
    await expect(page.locator(".deck-stage")).toHaveCount(0);
  }
}

async function captureAt(
  browser: Browser,
  fixture: AcceptanceFixture,
  width: number,
  dpr: number,
): Promise<void> {
  const context = await browser.newContext({
    baseURL: fixture.appOrigin,
    storageState: fixture.storageState,
    viewport: { width, height: VIEWPORTS.find((size) => size.width === width)!.height },
    deviceScaleFactor: dpr,
    locale: "en-US",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.clock.setFixedTime(FIXED_TIME);
  const viewer = await loginViewer(browser, fixture, width, dpr);
  viewer.page.setDefaultTimeout(15_000);
  try {
    await capturePanelSet(page, fixture, width, dpr);
    await captureEmpty(page, fixture, width, dpr);
    await captureOffFormat(page, fixture, width, dpr);
    await captureInspector(page, fixture, width, dpr);
    await captureStage(page, fixture, viewer.page, width, dpr);
    await capturePdf(page, fixture, width, dpr);
    await capturePdfNoSlides(page, fixture, width, dpr);
    await captureVariants(page, fixture, width, dpr);
  } finally {
    await viewer.context.close();
    await context.close();
  }
}

let fixture: AcceptanceFixture | null = null;

test.describe.configure({ mode: "serial" });

test("prepare the acceptance rooms", async ({ page, browser }) => {
  test.setTimeout(420_000);
  page.setDefaultTimeout(15_000);
  mkdirSync(APP_DIR, { recursive: true });
  const account = await freshBoard(page, "deck-acceptance", {
    title: "Запуск онбординга · обзор",
    template: "empty",
  });
  fixture = await buildAcceptanceFixture(page, browser, account);
  // The fixture is evidence too: a room that lost a slide is cheaper to see here than in
  // eighteen screenshots.
  console.log(
    `[deck-acceptance] base=${fixture.rooms.base.slug} viewer=${fixture.viewer.email} ` +
      `origin=${fixture.appOrigin}`,
  );
});

for (const dpr of DPRS) {
  test(`capture ${VIEWPORTS.length} viewports at DPR ${dpr}`, async ({ browser }) => {
    test.setTimeout(900_000);
    expect(fixture, "the fixture test runs first").not.toBeNull();
    for (const { width } of VIEWPORTS) {
      await captureAt(browser, fixture!, width, dpr);
    }
  });
}

test.afterAll(() => {
  writeManifest();
});
