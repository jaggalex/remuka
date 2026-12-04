import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { openBoard, openBoardMenu, register, seedNote } from "./helpers";

type ToolReply = { isError: boolean; content: Array<{ text: string }> };

test.use({ trace: "off", screenshot: "off", video: "off" });

async function callRoomMcp(
  baseURL: string,
  secret: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolReply> {
  const child = spawn(process.execPath, [resolve("scripts/mcp-server.mjs")], {
    env: { ...process.env, REMO_AGENT_TOKEN: "", REMO_ROOM_TOKEN: secret, REMO_API_URL: `${baseURL}/api` },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  child.stderr.resume();
  const closed = once(child, "close");
  child.stdin.end(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  }) + "\n");
  const timer = setTimeout(() => child.kill(), 15_000);
  try {
    expect((await closed)[0]).toBe(0);
    return JSON.parse(output.trim()).result;
  } finally {
    clearTimeout(timer);
  }
}

test("external MCP seeds a feature map and a reading session extends it after a human edit", async ({ page, baseURL }) => {
  const { boardId } = await register(page, "external-mcp", { title: "Product feature map" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => { sessionStorage.setItem("mcp-test-clipboard", value); },
      },
    });
  });
  const grants = `/api/boards/${boardId}/external-agent-grants`;
  const grant = async (mode: string) => {
    await openBoardMenu(page, "propertiesAccess");
    await page.getByRole("menuitem", { name: "External agent" }).click();
    const dialog = page.getByRole("dialog", { name: "External agent" });
    await dialog.getByText("Local setup with Node.js", { exact: true }).click();
    await dialog.getByRole("combobox", { name: "Permission" }).selectOption(mode);
    const issued = page.waitForResponse(response => response.url().endsWith(grants) && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Create access" }).click();
    const response = await issued;
    expect(response.ok()).toBe(true);
    const { grant } = await response.json() as { grant: { id: string } };
    await dialog.getByRole("button", { name: "Copy configuration" }).click();
    const config = await page.evaluate(() => {
      const value = sessionStorage.getItem("mcp-test-clipboard");
      sessionStorage.removeItem("mcp-test-clipboard");
      return value;
    });
    const secret = JSON.parse(config!).mcpServers.remuka.env.REMO_ROOM_TOKEN as string;
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(dialog).toBeHidden();
    return { secret, grant };
  };
  await openBoard(page, boardId, { template: "empty" });
  await seedNote(page, boardId, { x: -850, y: 0 }, undefined, "Human control");
  const writer = await grant("append");
  const tool = (secret: string, name: string, args: Record<string, unknown> = {}) =>
    callRoomMcp(baseURL!, secret, name, args);
  expect((await tool(writer.secret, "read_objects")).isError).toBe(true);
  const map = {
    idempotencyKey: "feature-map",
    objects: [
      { id: "canvas", type: "frame", x: 0, y: 0, width: 500, height: 440, content: "Canvas stream" },
      { id: "access", type: "frame", x: 550, y: 0, width: 500, height: 440, content: "Access stream" },
      { id: "notes", type: "sticky_note", x: 0, y: -70, parentId: "canvas", content: "Draw a diagram" },
      { id: "links", type: "sticky_note", x: 550, y: -70, parentId: "access", content: "Invite a collaborator" },
      { id: "hypothesis", type: "text", x: 0, y: 95, parentId: "canvas", content: "Feature canvas · hypothesis" },
    ],
  };
  const seeded = await tool(writer.secret, "append_objects", map);
  expect(seeded.isError, seeded.content[0]?.text).toBe(false);
  const replay = await tool(writer.secret, "append_objects", map);
  expect(JSON.parse(replay.content[0].text).result).toEqual(JSON.parse(seeded.content[0].text).result);
  await seedNote(page, boardId, { x: 950, y: 0 }, undefined, "Human: check guest welcome");

  const reader = await grant("read_append");
  await expect.poll(async () => (await tool(reader.secret, "read_objects")).content[0].text)
    .toContain("Human: check guest welcome");
  const before = await tool(reader.secret, "read_objects");
  expect(before.isError, before.content[0]?.text).toBe(false);
  expect(before.content[0].text).toContain("Human: check guest welcome");
  expect(before.content[0].text).toContain("Human control");
  expect(JSON.parse(before.content[0].text).objects).toHaveLength(7);
  const second = await tool(reader.secret, "append_objects", {
    idempotencyKey: "guest-welcome-canvas",
    objects: [{ id: "guest", type: "text", x: 950, y: 300, content: "Guest welcome · open question" }],
  });
  expect(second.isError, second.content[0]?.text).toBe(false);
  await expect.poll(async () => (await tool(reader.secret, "read_objects")).content[0].text)
    .toContain("Guest welcome · open question");
  const after = await tool(reader.secret, "read_objects");
  expect(after.content[0].text).toContain("Guest welcome · open question");
  expect(after.content[0].text).toContain("Human: check guest welcome");
  expect(JSON.parse(after.content[0].text).objects).toHaveLength(8);

  for (const { grant: { id } } of [writer, reader]) {
    expect((await page.request.delete(`${grants}/${id}`)).ok()).toBe(true);
  }
  expect((await tool(writer.secret, "append_objects", map)).isError).toBe(true);
  expect((await tool(reader.secret, "read_objects")).isError).toBe(true);
});
