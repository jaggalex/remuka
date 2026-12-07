import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { freshBoard, openFacilitation } from "./helpers";

for (const width of [390, 1440]) {
  test("facilitation tabs share one panel; Show opens the deck sheet at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await freshBoard(page, "run-tabs-" + width, { template: "empty" });
    await openFacilitation(page);
    await page.getByRole("menuitem", { name: /Timer/ }).click();
    const panel = page.locator(".facilitation-panel");
    const tabs = panel.getByRole("tablist", { name: "Run", exact: true });
    await expect(tabs.getByRole("tab")).toHaveCount(4);
    const initial = await panel.elementHandle();
    for (const [name, body] of [["Vote", "Voting session"], ["Follow", "Followers"], ["Timer", "Shared timer"]]) {
      await tabs.getByRole("tab", { name, exact: true }).click();
      await expect(panel.getByRole("tabpanel")).toHaveAccessibleName(body);
      await expect(panel.getByRole("heading", { name: body, exact: true })).toBeVisible();
      expect(await initial!.evaluate(el => el === document.querySelector(".facilitation-panel"))).toBe(true);
    }
    const audit = await new AxeBuilder({ page }).include(".facilitation-panel").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(audit.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // The Show tab owns the 380 px deck sheet, not a fifth tab panel inside the run
    // panel (ADR-337); it replaces the old shared shell on purpose.
    await tabs.getByRole("tab", { name: "Show", exact: true }).click();
    await expect(panel).toHaveCount(0);
    const deck = page.locator(".deck-panel");
    await expect(deck).toBeVisible();
    await expect(deck.getByRole("heading", { name: /^(?:Deck|Колода)$/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(deck).toHaveCount(0);
  });
}
