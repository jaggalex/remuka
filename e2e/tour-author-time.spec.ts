import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { register, openBoard, waitForBoardEditor, openDeckPanel, openBoardMenu, seedObject, freshBoard, addSticky, ensureProperties, openFold } from "./helpers";

test("a highlight keeps the original tour and an explicit board-only export excludes both routes", async ({ page }) => {
  const { boardId, slug } = await register(page, "marked");
  const note = await seedObject(page, boardId, { type: "sticky_note", x: 0, y: 0, width: 200, height: 200, content: "Check order" });
  const stepId = randomUUID();
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const url = "/api/boards/" + boardId;
  const headers = { "X-CSRF-Token": csrfToken, "X-Remo-Tour-Schema": "2" };
  const result = await page.request.post(url + "/tours", {
    headers, data: { action: "save", requestId: randomUUID(), tour: {
      schema: 1, tourId: randomUUID(), revision: null, title: "Payments", goal: "", locale: "en",
      order: [stepId], byId: { [stepId]: {
        stepId, title: "Intro", seconds: 6, caption: "First", target: { kind: "widget", widgetId: note },
      } },
    } },
  });
  expect(result.status(), await result.text()).toBe(200);
  const original = (await result.json()).tour;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await openBoard(page, slug, {template: "empty"});
  await waitForBoardEditor(page);
  await openDeckPanel(page);
  await button("Tours").click();
  await button("Edit Payments").click();
  await page.locator(".ta-attention summary").click();
  await page.locator(".ta-attention button").first().click();
  await expect(page.getByLabel("Tour title", {exact:true})).toHaveValue("Payments (copy)");
  await expect(page.locator(".ta-attention summary")).toBeVisible();
  await expect(page.locator(".ta-attention")).toHaveJSProperty("open", true);
  const seconds = page.getByRole("spinbutton", { name: "Seconds" });
  await seconds.clear();
  await seconds.fill("4");
  await button("Save tour").click();
  await expect(button("Edit Payments (copy)")).toBeVisible();
  const saved = await (await page.request.get(url + "/tours", { headers })).json();
  expect(saved.tours[0]).toEqual(original);
  expect(saved.tours[1].schema).toBe(2);
  const copy = saved.tours[1];
  const cue = copy.byId[copy.order[0]].accents[0];
  expect(cue.anchor.widgetId).toBe(note);
  expect(cue.endMs).toBe(4000);
  await button("Close tours").click();
  await openBoardMenu(page);
  await page.getByRole("menuitem", { name: /^Export/ }).click();
  const dialog = page.locator(".export-dialog");
  await dialog.getByRole("radio", { name: /Room backup/ }).click();
  const include = dialog.getByLabel("Include saved room tours");
  await expect(include).toBeChecked();
  await include.uncheck();
  const download = page.waitForEvent("download");
  await button("Download backup").click();
  const file = JSON.parse(await readFile(await (await download).path(), "utf8"));
  expect(file.version).toBe(3);
  expect(file.tours).toBeUndefined();
  expect(file.widgets[note]).toBeTruthy();
  const full = await (await page.request.get(url + "/backup")).json();
  expect(full.tours.schema).toBe(2);
  expect(full.tours.items).toHaveLength(2);
  const restored = await page.request.post(url + "/backup/import", { headers, data: full });
  expect(restored.status(), await restored.text()).toBe(200);
  const after = await (await page.request.get(url + "/tours", { headers })).json();
  expect(after.tours).toHaveLength(2);
  const timed = after.tours.find((tour: {schema:number}) => tour.schema === 2);
  const next = timed.byId[timed.order[0]];
  expect(next.accents[0].id).not.toBe(cue.id);
  expect(next.accents[0].anchor.widgetId).not.toBe(note);
  expect(next.target.widgetId).toBe(next.accents[0].anchor.widgetId);
});

test("an author checks a changed object at its exact time without resetting the route", async ({ page }) => {
  const { boardId } = await freshBoard(page, "time-check");
  const id = await addSticky(page);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  const stepId = randomUUID(), tourId = randomUUID();
  const url = "/api/boards/" + boardId + "/tours";
  const { csrfToken } = await (await page.request.get("/api/auth/me")).json();
  const headers = { "X-CSRF-Token": csrfToken, "X-Remo-Tour-Schema": "2" };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const res = await page.request.post(url, { headers, data: {
    action: "save", requestId: randomUUID(), tour: {
      schema: 2, tourId, revision: null, title: "Review", goal: "", locale: "en", order: [stepId],
      byId: { [stepId]: {
        stepId, title: "Payment", target: { kind: "overview" }, durationMs: 8000, caption: "",
        accents: [{ id: randomUUID(), anchor: { kind: "widget", widgetId: id },
          effect: "outline", startMs: 4000, endMs: 6000 }],
        captions: [{ id: randomUUID(), text: "At four", startMs: 4000, endMs: 5000 }],
      } },
    },
  } });
  expect(res.status(), await res.text()).toBe(200);
  await ensureProperties(page);
  await openFold(page, "Name and link");
  await page.locator(".inspector").getByLabel("Name").fill("New name");
  await page.keyboard.press("Enter");
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved");
  await openDeckPanel(page);
  await button("Tours").click();
  await button("Edit Review").click();
  await button("Object changed · 4 s").click();
  await expect(page.locator(".rm-tour-player")).toHaveAttribute("data-state", "paused");
  await expect(page.locator(".rm-tour-copy p")).toHaveText("At four");
  await button("Close tour").click();
  await page.getByLabel("Reviewed", { exact:true }).check();
  await button("Save tour").click();
  await expect(button("Edit Review")).toBeVisible();
  const current = await (await page.request.get(url, {headers})).json();
  expect(current.reviews[tourId]).toEqual([]);
  expect(current.tours[0].byId[stepId].accents[0].startMs).toBe(4000);
});
