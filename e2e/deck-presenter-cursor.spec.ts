import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { freshBoard, openBoard, PASSWORD, startPresentation } from "./helpers";

/**
 * The presenter's cursor on the clean stage (ADR-337 §12, BUILD-BRIEF §12.3).
 *
 * The pointer is awareness, so this scenario needs two real sessions: the presenter
 * moves over the slide, a late audience joins, and a third peer keeps its cursor on the
 * board. The audience must draw exactly one cursor — the presenter's — in its colour,
 * lose it when the pointer leaves the card, and lose it for good when the show stops.
 */

const rgb = (hex: string): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
};

interface PresenceReadout {
  self: boolean;
  presenting: { frameId: string } | null;
  cursor: { x: number; y: number } | null;
  color: string;
  label: string;
}

/** A second session of the same account, signed in through the API. */
async function secondSession(
  browser: Browser,
  email: string,
  slug: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const login = await page.request.post("/api/auth/login", {
    data: { email, password: PASSWORD },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
  await openBoard(page, slug);
  return { context, page };
}

const peers = (page: Page) =>
  page.evaluate(
    () =>
      ((window as unknown as { __remo?: { presence?: PresenceReadout[] } }).__remo?.presence ??
        []) as PresenceReadout[],
  );

test("the audience sees only the presenter's cursor and Esc clears it", async ({ page, browser }) => {
  const account = await freshBoard(page, "deck-cursor", { user: "Presenter" });
  await startPresentation(page);
  const stage = page.locator(".deck-stage.is-presenter");
  await expect(stage).toBeVisible();

  const card = await page.locator(".deck-stage-card").boundingBox();
  expect(card, "the stage card is laid out").not.toBeNull();
  const center = {
    x: Math.round(card!.x + card!.width / 2),
    y: Math.round(card!.y + card!.height / 2),
  };
  // The stage, not the board and its cursor layer, is what receives this pointer.
  expect(
    await page.evaluate(
      ({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".deck-stage")),
      center,
    ),
  ).toBe(true);

  const audienceSession = await secondSession(browser, account.email, account.slug);
  const peerSession = await secondSession(browser, account.email, account.slug);
  try {
    const audience = audienceSession.page;
    const peer = peerSession.page;

    await expect(audience.locator(".present-join")).toBeVisible({ timeout: 10_000 });
    await audience.locator(".present-join").getByRole("button", { name: "Watch", exact: true }).click();
    await expect(audience.locator(".deck-stage.is-audience")).toBeVisible();

    // A third peer marks the board; the audience's stage must not echo that cursor.
    await expect
      .poll(async () => (await peers(audience)).length)
      .toBeGreaterThanOrEqual(3);
    await peer.mouse.move(420, 420);
    await expect
      .poll(async () => (await peers(audience)).filter((entry) => !entry.self && !entry.presenting && entry.cursor).length)
      .toBeGreaterThanOrEqual(1);

    // The presenter moves over the slide: exactly one cursor appears, in their colour.
    await page.mouse.move(center.x, center.y);
    const cursor = audience.locator(".deck-stage-cursor");
    await expect(cursor).toHaveCount(1);
    await expect(cursor).toBeVisible();
    // The audience's card is the same size here, so the same point of the slide lands on
    // the same screen point: a world → screen mapping, not a copy of the presenter's card.
    const drawnAt = await cursor.boundingBox();
    expect(drawnAt!.x).toBeCloseTo(center.x, 0);
    expect(drawnAt!.y).toBeCloseTo(center.y, 0);
    const drawn = await audience.evaluate(() => {
      const root = document.querySelector(".deck-stage-cursor");
      const plate = document.querySelector(".deck-stage-cursor-name");
      const list = (window as unknown as { __remo?: { presence?: PresenceReadout[] } }).__remo
        ?.presence ?? [];
      const presenter = list.find((entry) => !entry.self && entry.presenting);
      return {
        background: plate ? getComputedStyle(plate).backgroundColor : null,
        label: plate?.textContent ?? "",
        pointerEvents: root ? getComputedStyle(root).pointerEvents : null,
        color: presenter?.color ?? null,
      };
    });
    expect(drawn.label).toContain("Presenter");
    expect(drawn.pointerEvents).toBe("none");
    expect(drawn.color).not.toBeNull();
    expect(drawn.background).toBe(rgb(drawn.color!));

    // Off the card the pointer is not on the slide: the dot goes away instead of sticking.
    await page.mouse.move(2, 2);
    await expect(cursor).toHaveCount(0);

    // Back on the slide it returns, and stopping the show clears it everywhere.
    await page.mouse.move(center.x, center.y);
    await expect(cursor).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".deck-stage")).toHaveCount(0);
    await expect(audience.locator(".deck-stage")).toHaveCount(0, { timeout: 10_000 });
    await expect(audience.locator(".deck-stage-cursor")).toHaveCount(0);

    // No stale dot survives the stop: the presenter's own awareness cursor is null.
    await expect
      .poll(async () => (await peers(page)).find((entry) => entry.self)?.cursor ?? null)
      .toBeNull();
  } finally {
    await peerSession.context.close();
    await audienceSession.context.close();
  }
});
