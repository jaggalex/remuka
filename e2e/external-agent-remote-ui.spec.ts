import { createHash, randomBytes } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { freshBoard, openBoardMenu, PASSWORD, register } from "./helpers";
import { E2E_DATABASE_URL } from "./ports";

test.use({ trace: "off", screenshot: "off", video: "off" });

const billingEnabled = process.env.E2E_BILLING === "1";
const callback = "http://127.0.0.1:56281/callback/test-client";

async function authorizeEndpoint(page: Page, boardId: string): Promise<string> {
  const settings = await page.request.get(`/api/boards/${boardId}/external-agent-grants`);
  const { remoteUrl } = await settings.json();
  const remote = new URL(remoteUrl);
  const registration = await page.request.post("/api/room-mcp-oauth/register", {
    data: { client_name: "Remuka acceptance client", redirect_uris: [callback], token_endpoint_auth_method: "none" },
  });
  expect(registration.status()).toBe(201);
  const { client_id: clientId } = await registration.json();
  const url = new URL("/api/room-mcp-oauth/authorize", remote.origin);
  url.search = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: callback, resource: remote.href,
    code_challenge_method: "S256", code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"),
    state: "acceptance", scope: "room.append room.read",
  }).toString();
  return url.href;
}

test("the room exposes its remote URL, standalone skill and copyable product example", async ({ page }) => {
  test.skip(billingEnabled, "Uses the self-host entitlement");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text: string) => { document.documentElement.dataset.remoTestCopied = text; },
    } });
  });
  const owner = await freshBoard(page, "remote-mcp-room", { template: "empty" });
  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: "External agent" }).click();
  const dialog = page.getByRole("dialog", { name: "External agent" });
  const urlInput = dialog.getByRole("textbox", { name: "Room MCP URL" });
  await expect(urlInput).toBeVisible();
  const url = new URL(await urlInput.inputValue());
  expect(url.pathname).toBe(`/api/room-mcp/${owner.boardId}`);
  expect(url.search).toBe("");
  await dialog.getByRole("button", { name: "Copy MCP URL" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-remo-test-copied", url.href);
  const [skill] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("link", { name: "Download the Remuka MCP skill" }).click(),
  ]);
  expect(skill.suggestedFilename()).toBe("SKILL.md");
  await dialog.getByText("Example · Seed a product feature map", { exact: true }).click();
  await dialog.getByRole("button", { name: "Copy example" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-remo-test-copied", /create a frame for each product stream/);
});

test("the signed-out OAuth flow preserves its consent ticket and returns to the client after approval", async ({ page, browser }) => {
  test.skip(billingEnabled, "Uses the self-host entitlement");
  const owner = await register(page, "remote-consent-owner", { title: "Product feature map" });
  const authorize = await authorizeEndpoint(page, owner.boardId);
  const context = await browser.newContext();
  try {
    const guest = await context.newPage();
    let returned = false;
    await guest.route(`${callback}*`, async route => {
      const request = new URL(route.request().url());
      returned = request.searchParams.has("code") && request.searchParams.get("state") === "acceptance";
      await route.fulfill({ contentType: "text/plain", body: "Authorization returned" });
    });
    await guest.goto(authorize);
    const consent = guest.getByRole("dialog", { name: "Connect an external agent" });
    await expect(consent.getByRole("button", { name: "Sign in" })).toBeVisible();
    const request = new URL(guest.url());
    expect(request.searchParams.get("room")).toBe(owner.boardId);
    expect(request.searchParams.has("roomMcpConsent")).toBe(true);
    await consent.getByRole("button", { name: "Sign in" }).click();
    await guest.getByLabel("Email").fill(owner.email);
    await guest.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await guest.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(consent).toContainText("Product feature map");
    await expect(consent).toContainText("Remuka acceptance client");
    expect(guest.url() === request.href).toBe(true);
    await expect(consent.getByRole("combobox", { name: "Permission" })).toHaveValue("append");
    await consent.getByRole("combobox", { name: "Permission" }).selectOption("read_append");
    await consent.getByRole("button", { name: "Allow access" }).click();
    await expect(guest.getByText("Authorization returned")).toBeVisible();
    expect(returned).toBe(true);
  } finally {
    await context.close();
  }
});

test("a manager can approve on another device while the original browser returns to the MCP client", async ({ page, browser }) => {
  test.skip(billingEnabled, "Uses the self-host entitlement");
  const owner = await register(page, "remote-delegated-owner", { title: "Delegated product map" });
  const authorize = await authorizeEndpoint(page, owner.boardId);
  const context = await browser.newContext();
  try {
    const guest = await context.newPage();
    let returned = false;
    await guest.route(`${callback}*`, async route => {
      const request = new URL(route.request().url());
      returned = request.searchParams.has("code") && request.searchParams.get("state") === "acceptance";
      await route.fulfill({ contentType: "text/plain", body: "Authorization returned" });
    });
    await guest.goto(authorize);
    const approvalLink = guest.getByRole("textbox", { name: "Approval link" });
    await expect(approvalLink).toBeVisible();
    await page.goto(await approvalLink.inputValue());
    const consent = page.getByRole("dialog", { name: "Connect an external agent" });
    await expect(consent).toContainText("Delegated product map");
    await consent.getByRole("button", { name: "Allow access" }).click();
    await expect(consent).toContainText("Access approved");
    await expect(guest.getByText("Authorization returned")).toBeVisible();
    expect(returned).toBe(true);
  } finally {
    await context.close();
  }
});

test("Free room managers can discover the connector and download the skill", async ({ page }) => {
  test.skip(!billingEnabled, "Requires pnpm e2e --billing");
  await freshBoard(page, "free-remote-mcp", { template: "empty" });
  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: "External agent" }).click();
  const dialog = page.getByRole("dialog", { name: "External agent" });
  await expect(dialog.getByText(/requires a plan with integrations/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Download the Remuka MCP skill" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "See plans" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Copy MCP URL" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Create access" })).toHaveCount(0);
});

test("the manager of a frozen Free room can revoke a grant from before the downgrade", async ({ page }) => {
  test.skip(!billingEnabled, "Requires pnpm e2e --billing");
  const owner = await register(page, "frozen-remote-mcp");
  const { user } = await (await page.request.get("/api/auth/me")).json();
  const another = await page.request.post(`/api/orgs/${owner.orgId}/boards`, { data: { title: "Active room" } });
  expect(another.ok()).toBe(true);
  const { board } = await another.json();

  // The granted token existed before the downgrade. Only the test workspace receives the fixture.
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `insert into external_agent_grants (org_id, board_id, issuer_id, token_hash, mode, expires_at)
        values ($1, $2, $3, $4, 'append', now() + interval '1 hour')`,
      [owner.orgId, owner.boardId, user.id, randomBytes(32)],
    );
  } finally {
    await db.end();
  }
  const freeze = await page.request.put(`/api/orgs/${owner.orgId}/billing/frozen-rooms`, { data: { boardIds: [board.id] } });
  expect(freeze.ok()).toBe(true);
  await page.goto(`/?room=${owner.boardId}&lang=en`);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "External agent" });
  await expect(dialog.getByText(/requires a plan with integrations/)).toBeVisible();
  await dialog.getByRole("button", { name: "Revoke access" }).click();
  await expect(dialog.getByText("No external sessions have active access.")).toBeVisible();
});
