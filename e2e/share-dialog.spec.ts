import { expect, test } from "@playwright/test";
import { freshBoard } from "./helpers";

/**
 * Room access on @remo/ui controls (audit M3, sketch D1).
 *
 * The dialog keeps its behaviour — invite, link, password, expiry — and gains the form
 * rules: labelled fields, one primary action, an error next to the field it is about,
 * and a type scale of three sizes inside the body.
 */
test("room access invites, opens the link and puts an error on its field", async ({ page }) => {
  await freshBoard(page, "share-dialog");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Invite to the room" });
  await expect(dialog).toBeVisible();

  // Labelled fields, not placeholders standing in for labels.
  await dialog.getByRole("textbox", { name: "Who to invite" }).fill("nobody-yet@example.com");
  await expect(dialog.getByLabel("Role", { exact: true })).toHaveValue("viewer");
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  // No account with that email: the honest answer is an invitation link to send.
  await expect(dialog.getByLabel(/No account with that email yet/)).toHaveValue(/invite/);

  const link = dialog.getByRole("switch", { name: "Guest link" });
  await expect(link).not.toBeChecked();
  await expect(dialog.getByText("Guests can view the room without an account and vote when the host opens a vote.")).toBeVisible();
  // The switch paints its track over the 1 × 1 native input; a person clicks the track.
  await dialog.locator(".share-guest-head .rm-switch").click();
  await expect(link).toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Guest link" })).toHaveValue(/\/r\//);

  // A refused expiry is said on the expiry field, not in a banner at the top.
  const expiry = dialog.getByLabel("Expiry date and time");
  await expiry.fill("2020-01-01T10:00");
  await dialog.getByRole("button", { name: "Set expiry" }).click();
  await expect(expiry).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("alert")).toContainText("The expiry must be in the future.");

  // Type: the title is larger than a group heading, and the body text uses at most three
  // sizes (group, body, caption). Controls carry their own scale and are left out.
  const type = await dialog.evaluate((root) => {
    const size = (el: Element) => Number.parseFloat(getComputedStyle(el).fontSize);
    const sizes = new Set<number>();
    const body = root.querySelector(".share-body")!;
    for (const el of body.querySelectorAll("*")) {
      if (el.closest(".rm-field, .rm-btn, .rm-banner, select, input")) continue;
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (ownText) sizes.add(size(el));
    }
    return {
      title: size(root.querySelector(".rm-dialog-title")!),
      group: size(root.querySelector(".share-group-title")!),
      sizes: [...sizes].sort((a, b) => a - b),
    };
  });
  expect(type.title).toBeGreaterThan(type.group);
  expect(type.sizes.length, `body sizes: ${type.sizes.join(", ")}`).toBeLessThanOrEqual(3);
});

test("a refused role explains the plan limit and preserves the invitation", async ({ page }) => {
  await freshBoard(page, "share-plan");
  await page.route("**/grants", async route => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({ status: 402, json: { error: "PLAN_FEATURE", feature: "roles.advanced", plan: "free" } });
  });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Invite to the room" });
  await dialog.getByRole("textbox", { name: "Who to invite" }).fill("colleague@example.com");
  await dialog.getByLabel("Role", { exact: true }).selectOption("commenter");
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  const notice = page.getByRole("dialog", { name: "Plan limit" });
  await expect(notice).toContainText("Advanced roles");
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(dialog.getByRole("textbox", { name: "Who to invite" })).toHaveValue("colleague@example.com");
  await expect(dialog.getByLabel("Role", { exact: true })).toHaveValue("commenter");
});
