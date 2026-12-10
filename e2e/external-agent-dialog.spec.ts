import { expect, test } from "@playwright/test";
import { freshBoard, openBoard, openBoardMenu, register } from "./helpers";

// A trace includes response bodies and screenshots of the one-time configuration.
test.use({ trace: "off", screenshot: "off", video: "off" });

test("the room manager configures and revokes an external agent grant", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (config: string) => {
          const settings = JSON.parse(config).mcpServers.remuka;
          document.documentElement.dataset.remoTestCopied = String(/^remo_room_/.test(settings.env.REMO_ROOM_TOKEN));
        },
      },
    });
  });
  const owner = await freshBoard(page, "external-agent-dialog", { template: "empty" });
  const room = `/api/boards/${owner.boardId}/external-agent-grants`;
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await page.getByRole("dialog", { name: "Invite to the room" })
    .getByRole("button", { name: "External agent", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "External agent" });
  await dialog.getByText("Local setup with Node.js", { exact: true }).click();
  await expect(dialog.getByText(/edit the objects it creates/)).toBeVisible();
  await expect(dialog).toContainText("Objects created by people or with other grants are read-only.");
  await expect(dialog).toContainText("connect two objects it adds in the same request");
  const duration = dialog.getByRole("spinbutton", { name: "Duration in minutes (1–1440)" });
  await expect(duration).toHaveValue("60");
  await duration.fill("1441");
  await expect(dialog.getByRole("button", { name: "Create access" })).toBeDisabled();
  await duration.fill("120");

  const issued = page.waitForResponse(response => response.url().endsWith(room) && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create access" }).click();
  expect((await issued).ok()).toBe(true);
  const configField = dialog.getByRole("textbox", { name: "MCP configuration" });
  await expect(configField).toBeVisible();
  const config = JSON.parse(await configField.inputValue()).mcpServers.remuka;
  expect(config.command).toBe("node");
  expect(config.args[0]).toMatch(/\/scripts\/mcp-server\.mjs$/);
  expect(config.env.REMO_API_URL).toBe(new URL("/api", page.url()).href);
  expect(config.env.REMO_ROOM_TOKEN).toBe("••••••••");
  await dialog.getByRole("button", { name: "Copy configuration" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-remo-test-copied", "true");
  const activeAccess = dialog.getByRole("region", { name: "Active access" });
  await expect(activeAccess.getByRole("listitem")).toContainText("Room collaboration");

  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  }
  await configField.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await page.getByRole("dialog", { name: "Invite to the room" })
    .getByRole("button", { name: "External agent", exact: true }).click();
  await expect(activeAccess.getByRole("listitem")).toHaveCount(1);
  await expect(configField).toHaveCount(0);

  const revoked = page.waitForResponse(response => response.url().includes(`${room}/`) && response.request().method() === "DELETE");
  await activeAccess.getByRole("button", { name: "Revoke access" }).click();
  expect((await revoked).ok()).toBe(true);
  await expect(activeAccess.getByText("No external sessions have active access.")).toBeVisible();
});

test("a room editor cannot issue external agent grants", async ({ page, browser }) => {
  const owner = await register(page, "external-agent-owner");
  const context = await browser.newContext();
  try {
    const peer = await context.newPage();
    const editor = await register(peer, "external-agent-editor");
    const { user } = await (await peer.request.get("/api/auth/me")).json();
    const invite = await page.request.post(`/api/orgs/${owner.orgId}/invitations`, { data: { email: editor.email } });
    const token = new URL((await invite.json()).url).searchParams.get("invite");
    expect((await peer.request.post("/api/invitations/accept", { data: { token } })).ok()).toBe(true);
    const grant = await page.request.post(`/api/boards/${owner.boardId}/grants`, {
      data: { subjectType: "user", subjectId: user.id, role: "editor" },
    });
    expect(grant.ok()).toBe(true);
    await openBoard(peer, owner.slug, { template: "empty" });
    await openBoardMenu(peer, "propertiesAccess");
    await expect(peer.getByRole("menuitem", { name: "External agent", exact: true })).toHaveCount(0);
    const issued = await peer.request.post(`/api/boards/${owner.boardId}/external-agent-grants`, {
      data: { mode: "collaborate" },
    });
    expect(issued.status()).toBe(403);
  } finally {
    await context.close();
  }
});
