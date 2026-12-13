import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { register, openBoard, openDeckPanel, seedObject, waitForBoardEditor } from "./helpers";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("stage leaves deck and tour actions visible, and a slide can be reviewed with its text", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1249, height: 780 });
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), stage: true } });
  });
  const { boardId, slug } = await register(page, "slides");
  const frame = await seedObject(page, boardId, {
    type: "frame",
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    title: "Introduction",
  });
  const paragraph = { type: "text", x: 0, y: 0, width: 900, height: 200 };
  await seedObject(page, boardId, { ...paragraph, content: "Slide condition", parentId: frame });
  await seedObject(page, boardId, { ...paragraph, content: "Overlapping secret" });
  const stepId = randomUUID();
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const saved = await page.request.post("/api/boards/" + boardId + "/tours", {
    headers: { "X-CSRF-Token": csrfToken },
    data: {
      action: "save",
      requestId: randomUUID(),
      tour: {
        schema: 1,
        tourId: randomUUID(),
        revision: null,
        title: "Slides",
        locale: "en",
        goal: "",
        order: [stepId],
        byId: {
          [stepId]: {
            stepId,
            title: "Intro",
            caption: "",
            seconds: 20,
            target: { kind: "widget", widgetId: frame },
          },
        },
      },
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await openBoard(page, slug, { template: "empty" });
  await waitForBoardEditor(page);
  await expect(page.locator(".stage-banner")).toBeVisible();
  await openDeckPanel(page);
  const visible = async (selector: string) => {
    const control = page.locator(selector);
    await expect(control).toBeVisible();
    expect(
      await control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
    ).toBe(true);
  };
  await visible(".deck-close");
  await page.setViewportSize({ width: 390, height: 844 });
  await visible(".deck-close");
  await page.setViewportSize({ width: 1249, height: 780 });
  await button(page, "Tours").click();
  await visible(".tour-editor .ta-head button");
  await page.setViewportSize({ width: 390, height: 844 });
  await visible(".tour-editor .ta-head button");
  await page.setViewportSize({ width: 1249, height: 780 });
  await button(page, "Share Slides").click();
  await button(page, "Enable publishing").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Enable publishing", exact: true }).click();
  const include = page.getByLabel("Include contents of step frames");
  await expect(include).not.toBeChecked();
  await include.check();
  await button(page, "Review contents").click();
  await expect(page.locator(".tour-publish")).toContainText("Slide condition");
  await expect(page.locator(".tour-publish")).not.toContainText("Overlapping secret");
  await button(page, "View as guest").click();
  await expect(page.locator(".guest-stage")).toBeVisible();

  await button(page, "Close tour").click();
  await page.getByLabel("I checked the contents and tour text").check();
  await button(page, "Create link").click();
  const link = await page.getByLabel("Guest link", { exact: true }).inputValue();
  const guest = await browser.newPage({ locale: "en-US" });
  try {
    const opening = guest.waitForResponse((r) => r.url().endsWith("/open"));
    await guest.goto(link);
    const snapshot = await (await opening).text();
    expect(snapshot).toContain("Slide condition");
    expect(snapshot).not.toContain("Overlapping secret");
    expect(snapshot).not.toContain(frame);
    await button(guest, "Start tour").click();
    await expect(guest.locator(".rm-tour-player")).toContainText("Intro");
  } finally {
    await guest.close();
  }
});
