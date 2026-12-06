import { expect, test } from "@playwright/test";
import { freshBoard, openBoardMenu } from "./helpers";

/**
 * The room address is the owner's to change, and the change really is one-way for old
 * links (ADR-336). The unit and API tests cover uniqueness; this proves the screen, the
 * warning and the tab's own address.
 */
test("the owner changes the room address and the old link stops opening", async ({ page }) => {
  const account = await freshBoard(page, "room-address", { template: "empty" });
  const oldAddress = `/r/${account.slug}`;

  await openBoardMenu(page, "propertiesAccess");
  await page.getByRole("menuitem", { name: /Room settings/ }).click();
  const settings = page.getByRole("dialog", { name: "Room settings" });
  await expect(settings.getByText(`/r/${account.slug}`, { exact: false })).toBeVisible();

  await settings.getByRole("button", { name: "Change address" }).click();
  await settings.getByLabel("New address").fill("product-map-address");
  await settings.getByRole("button", { name: "Change address" }).click();

  // The consequence is named before the change, not after it.
  const confirm = page.getByRole("alertdialog", { name: "Change the room address?" });
  await expect(confirm).toContainText("/r/product-map-address");
  await expect(confirm).toContainText("stop opening");
  await confirm.getByRole("button", { name: "Change address" }).click();

  await expect(settings.getByText(/\/r\/product-map-address/)).toBeVisible();
  await expect(page).toHaveURL(/\/r\/product-map-address/);
  await settings.getByRole("button", { name: "Done" }).click();

  // The old address is a tombstone: even the owner's session gets no room from it.
  const reopened = await page.context().newPage();
  await reopened.goto(oldAddress);
  await expect(reopened.getByText("This link is inactive")).toBeVisible();

  // The new address opens the same room.
  await reopened.goto("/r/product-map-address");
  await expect(reopened.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
});
