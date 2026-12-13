import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { register, openBoard, openDeckPanel, seedNote, waitForBoardEditor } from "./helpers";
import type { Tour } from "../apps/web/src/tourTypes";

// Task creation returns one-time room tokens. Do not persist network payloads.
test.use({ trace: "off", screenshot: "off", video: "off" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function start(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          if (value.startsWith("{")) {
            const connections = Object.values(JSON.parse(value).mcpServers) as {
              env: { REMO_ROOM_TOKEN: string };
            }[];
            document.documentElement.dataset.config = String(
              connections.length === 2 &&
                connections.every((c) => c.env.REMO_ROOM_TOKEN.startsWith("remo_room_")),
            );
          } else {
            document.documentElement.dataset.prompt = String(
              value.includes("save_tour_draft") && !value.includes("remo_room_"),
            );
          }
        },
      },
    });
  });
  const { boardId, slug, orgId } = await register(page, "tour-agent");
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const headers = { "X-CSRF-Token": csrfToken };
  const source = await page.request.post("/api/orgs/" + orgId + "/boards", {
    headers,
    data: { title: "Internal decisions" },
  });
  expect(source.ok()).toBeTruthy();
  const sourceId = (await source.json()).board.id;
  const widgetId = await seedNote(page, sourceId, { x: 0, y: 0 }, undefined, "Private material");
  const stepId = randomUUID();
  const tour: Tour = {
    schema: 1,
    tourId: randomUUID(),
    revision: null,
    title: "Overview",
    goal: "Review the room",
    locale: "en",
    order: [stepId],
    byId: {
      [stepId]: {
        stepId,
        title: "Original step",
        target: { kind: "overview" },
        caption: "Initial text",
        seconds: 10,
      },
    },
  };
  const url = "/api/boards/" + boardId + "/tours";
  const response = await page.request.post(url, {
    headers,
    data: { action: "save", requestId: randomUUID(), tour },
  });
  expect(response.ok()).toBeTruthy();
  const base: Tour = (await response.json()).tour;
  await openBoard(page, slug, { template: "empty" });
  await waitForBoardEditor(page);
  await openDeckPanel(page);
  await button(page, "Tours").click();
  await button(page, "Draft with an agent").click();
  await page.getByLabel("Audience", { exact: true }).fill("New teammate");
  const allow = page.getByLabel("I allow my personal agent to receive these materials");
  await allow.check();
  await page.getByLabel("Internal decisions").check();
  await expect(button(page, "Start task")).toBeDisabled();
  await allow.check();
  const started = page.waitForResponse(
    (r) => r.url().endsWith("/tour-tasks") && r.request().postDataJSON().action === "start",
  );
  await button(page, "Start task").click();
  const result = await started;
  expect(result.status()).toBe(200);
  const task = await result.json();
  expect(task.sources).toHaveLength(1);
  await button(page, "Copy MCP settings").click();
  await button(page, "Copy prompt").click();
  await expect(page.locator("html")).toHaveAttribute("data-config", "true");
  await expect(page.locator("html")).toHaveAttribute("data-prompt", "true");
  const draft = {
    ...tour,
    title: "For a new teammate",
    tourId: task.tourId,
    byId: { [stepId]: { ...tour.byId[stepId]!, caption: "Approve a change" } },
  };
  return { task, base, draft, headers, url, sourceId, widgetId, stepId };
}

test("a tour proposal from another room requires human review and creates a new editable route", async ({
  page,
}) => {
  const { task, base, draft, url, sourceId, widgetId, stepId } = await start(page);
  const result = await page.request.post("/api/external-agent/save-tour-draft", {
    headers: { Authorization: "Bearer " + task.token, "Idempotency-Key": randomUUID() },
    data: {
      taskId: task.taskId,
      tourId: task.tourId,
      baseRevision: base.revision,
      draft,
      sourceRefs: [{ boardId: sourceId, widgetId, stepId }],
    },
  });
  expect(result.status(), await result.text()).toBe(200);
  await button(page, "Check for proposal").click();
  const panel = page.locator(".td-panel");
  await expect(panel).toContainText("Initial text");
  await expect(panel).toContainText("Approve a change");
  await expect(panel).toContainText("Source · Internal decisions");
  await expect(panel).not.toContainText("Private material");
  const save = button(page, "Save as new tour");
  await expect(save).toBeDisabled();
  await page.getByLabel("I checked the text and sources").check();
  await save.click();
  await expect(page.getByLabel("Tour title", { exact: true })).toHaveValue(draft.title);
  const tours: Tour[] = (await (await page.request.get(url)).json()).tours;
  expect(tours).toHaveLength(2);
  expect(tours).toContainEqual(base);
  const accepted = tours.find((t) => t.tourId === task.tourId);
  expect(accepted?.title).toBe(draft.title);
  expect(JSON.stringify(accepted)).not.toContain(sourceId);
});

test("manual tour JSON is validated and a revoked source clears the preview", async ({ page }) => {
  const { task, draft, sourceId, headers } = await start(page);
  await page.getByText("Import JSON", { exact: true }).click();
  const field = page.getByLabel("Paste the draft object");
  await field.fill(JSON.stringify({ ...draft, tourId: randomUUID() }));
  await button(page, "Validate JSON").click();
  await expect(page.locator(".td-panel")).toContainText("Check the JSON format");
  await field.fill(JSON.stringify(draft));
  await button(page, "Validate JSON").click();
  await expect(page.locator(".td-panel")).toContainText("Approve a change");
  await expect(page.locator(".td-panel")).toContainText("Manual import cannot verify");
  const revoked = await page.request.delete(
    "/api/boards/" + sourceId + "/external-agent-grants/" + task.sources[0].grantId,
    { headers },
  );
  expect(revoked.ok()).toBeTruthy();
  await expect(page.locator(".td-panel")).toContainText("Task access ended", { timeout: 12000 });
  await expect(page.locator(".td-panel")).not.toContainText("Approve a change");
  await expect(button(page, "Save as new tour")).toHaveCount(0);
  const cancelled = page.waitForResponse(
    (r) => r.url().endsWith("/tour-tasks") && r.request().postDataJSON().action === "cancel",
  );
  await page.locator(".td-panel footer").getByRole("button", { name: "Back to tours" }).click();
  expect([200, 404]).toContain((await cancelled).status());
  await expect(button(page, "Draft with an agent")).toBeVisible();
});

test("a manual change to the original tour survives a proposal conflict", async ({ page }) => {
  const { base, draft, url, headers } = await start(page);
  await page.getByText("Import JSON", { exact: true }).click();
  await page.getByLabel("Paste the draft object").fill(JSON.stringify(draft));
  await button(page, "Validate JSON").click();
  await page.getByLabel("I checked the text and sources").check();
  const edited = { ...base, title: "Manually edited" };
  const saved = await page.request.post(url, {
    headers,
    data: { action: "save", tour: edited, requestId: randomUUID() },
  });
  expect(saved.ok()).toBeTruthy();
  await button(page, "Save as new tour").click();
  await expect(page.locator(".td-panel")).toContainText("The tour or source material changed");
  await button(page, "Cancel task").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel task", exact: true }).click();
  await expect(button(page, "Edit Manually edited")).toBeVisible();
  expect((await (await page.request.get(url)).json()).tours).toHaveLength(1);
});
