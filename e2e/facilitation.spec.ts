import { expect, test } from "@playwright/test";
import {
  addSticky,
  seedNote,
  freshBoard,
  register,
  openBoard,
  openFacilitation,
  openPeople,
  zoomInTo,
  objectCount,
} from "./helpers";
import { screenOf } from "./touch-helpers";

test("the shared timer counts down, pauses and resumes", async ({ page }) => {
  await freshBoard(page, "timer");
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await page.getByRole("button", { name: "5 min", exact: true }).click();

  // The running countdown is a chip next to Run, not an item in the count of eight
  // (ADR-266 amendment): it appears on start, ticks and opens Facilitate at its section.
  const chip = page.locator(".topbar .session-chip").first();
  await expect(chip).toContainText(/^\d{2}:\d{2}$/);
  const first = await chip.innerText();
  await page.waitForTimeout(1_500);
  await expect(chip).not.toHaveText(first);
  await chip.click();
  const preset = page.getByRole("button", { name: "5 min", exact: true });
  await expect(preset).toHaveCount(0);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(preset).toHaveCount(0);
  await expect(page.locator(".timer-face")).toContainText("Paused by");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.locator(".timer-face")).toContainText("Set by");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(preset).toBeVisible();
});

test("the board timer repaints while nothing else changes", async ({ page }) => {
  await freshBoard(page, "timer-paint");
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await page.getByRole("button", { name: "5 min", exact: true }).click();

  // The header already re-renders once a second; the canvas has its own painter.
  // Without a clock dependency the board card stays at the value it had at the last
  // gesture, which is exactly what the screenshot showed.
  const before = await page.evaluate(
    () =>
      (window as unknown as { __remo: { perf: () => { board: number } } }).__remo.perf()
        .board,
  );
  await page.waitForTimeout(2_200);
  const after = await page.evaluate(
    () =>
      (window as unknown as { __remo: { perf: () => { board: number } } }).__remo.perf()
        .board,
  );
  expect(after).toBeGreaterThan(before);
});

test("the server caps votes and publishes the tally", async ({ page }) => {
  const account = await freshBoard(page, "vote");
  const objectId = await addSticky(page);
  const alternatives = [];
  for (let n = 1; n <= 2; n++) {
    alternatives.push(await seedNote(page, account.boardId, { x: 300 * n, y: 0 }, undefined, `Option ${n}`));
  }
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId, ...alternatives], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  const panel = page.getByRole("dialog", { name: "Voting session" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("2 votes per person");
  await expect(panel).toContainText("You have 2 of 2 votes left");
  // §9.14: the panel manages the session; votes are cast on the object (ADR-117).
  await expect(panel.getByRole("button", { name: /Vote for/ })).toHaveCount(0);
  await expect(page.locator(".vote-board-bar")).toContainText("you have 2 of 2");

  await panel.getByRole("button", { name: "Show session objects in the room" }).click();
  await expect(panel).toHaveCount(0);
  await page.locator(".vote-chip").first().getByRole("button", { name: /Vote for/ }).click();
  await expect(page.locator(".vote-board-bar")).toContainText("you have 1 of 2");

  const textCount = () => objectCount(page, "text");
  const textBefore = await textCount();

  // The line above the board opens the panel; «Завершить сейчас…» is one act with a
  // question, not a neighbour of «+1 min».
  await page.locator(".vote-board-bar").click();
  await expect(panel).toContainText("You have 1 of 2 votes left");
  await panel.getByRole("button", { name: "End now…" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("End voting for everyone?");
  await confirm.getByRole("button", { name: "End voting" }).click();

  await expect(page.locator(".vote-board-bar")).toContainText("Voting is over");
  const preview = await panel.locator(".vote-preview-line").allTextContents();
  expect(preview).toHaveLength(3);
  expect(preview.slice(1)).toEqual([expect.stringMatching(/^2\. .* — 0$/), expect.stringMatching(/^2\. .* — 0$/)]);
  const publication = page.waitForRequest((req) =>
    req.method() === "POST" && req.url().endsWith(`/boards/${account.boardId}/commands`) &&
    req.postDataJSON()?.command === "board.item.create",
  );
  await panel.getByRole("button", { name: "Publish in the room" }).click();
  await expect(panel.getByText("Published", { exact: true })).toBeVisible();
  expect((await publication).postDataJSON().input.content.split("\n").slice(1, -1)).toEqual(preview);
  // Publishing is a server command, and the result object arrives over the socket.
  await expect.poll(textCount, { timeout: 15_000 }).toBe(textBefore + 1);

  const sessions = await page.request.get(`/api/boards/${account.boardId}/vote-sessions`);
  const body = await sessions.json();
  expect(body.sessions[0].publishedAt).toBeTruthy();
});

test("the tally refreshes on its own, without touching the board", async ({ page, browser }) => {
  const account = await freshBoard(page, "vote-live", { user: "Session host" });
  const oldObject = await addSticky(page);
  const previous = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [oldObject], votesPerSubject: 1, minutes: 10, anonymous: false },
  });
  expect(previous.status()).toBe(201);
  const previousId = (await previous.json()).session.id as string;
  // The host is identified even in an anonymous session. Use a different person
  // for the earlier named ballot so a leaked voter is distinguishable from the host.
  const peer = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    const voter = await register(peer, "vote-prior", { user: "Prior voter" });
    const invitation = await page.request.post(`/api/boards/${account.boardId}/invitations`, {
      data: { email: voter.email, role: "viewer" },
    });
    expect(invitation.ok()).toBe(true);
    const token = new URL((await invitation.json()).url).searchParams.get("invite");
    expect((await peer.request.post("/api/invitations/accept", { data: { token } })).ok()).toBe(true);
    expect((await peer.request.post(`/api/vote-sessions/${previousId}/votes`, {
      data: { objectId: oldObject },
    })).ok()).toBe(true);
  } finally {
    await peer.close();
  }
  expect((await page.request.post(`/api/vote-sessions/${previousId}/end`)).ok()).toBeTruthy();
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ["obj-a", "obj-b"], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  const sessionId = (await created.json()).session.id as string;

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  await expect(page.locator(".vote-board-bar")).toContainText("you have 2 of 2");
  await expect(page.locator(".vote-list li")).toHaveCount(2);
  // An earlier session still has a live object and a named voter in this very room.
  // Neither becomes part of the anonymous session or enables its camera command.
  await expect(page.getByRole("button", { name: "Show session objects in the room" })).toBeDisabled();
  await expect(page.locator(".vote-session")).not.toContainText("Prior voter");
  await page.getByRole("tab", { name: "Results", exact: true }).click();
  await expect(page.locator(".vote-results .vote-summary")).toContainText("Prior voter");
  await expect(page.locator(".vote-results .vote-results-list > li")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Show session objects in the room" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Manage", exact: true }).click();

  // A vote arrives from another screen. Nobody moves the camera or the board: the
  // panel has to poll, because a vote is not a document change (ADR-074).
  const voted = await page.request.post(`/api/vote-sessions/${sessionId}/votes`, {
    data: { objectId: "obj-a" },
  });
  expect(voted.ok()).toBeTruthy();

  await expect
    .poll(async () => page.locator(".vote-list li").first().locator(".vote-count").innerText(), {
      timeout: 8_000,
    })
    .toBe("1");
  await expect(page.locator(".vote-board-bar")).toContainText("you have 1 of 2");
});

test("votes are cast on the object itself and stop when the session ends", async ({ page }) => {
  const account = await freshBoard(page, "vote-board");
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.ok()).toBeTruthy();
  const sessionId = (await created.json()).session.id as string;

  // The counter lives on the object, so "where do I vote" needs no dialog.
  const chip = page.locator(".vote-chip").first();
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await chip.getByRole("button", { name: /Vote for/ }).click();
  await expect(chip.locator(".vote-chip-count")).toHaveText("1");
  await expect(chip).toHaveClass(/mine/);
  // One object takes one vote, so a quota of two for it is one (ADR-377).
  await expect(page.locator(".vote-board-bar")).toContainText("you have 0 of 1");

  // The same chip takes the vote back.
  await chip.getByRole("button", { name: /Take back/ }).click();
  await expect(chip.locator(".vote-chip-count")).toHaveText("0");

  // Ending the session removes the controls at once: no vote against a closed tally.
  // The number stays on the object, marked as the final total (ТЗ §4.3).
  const ended = await page.request.post(`/api/vote-sessions/${sessionId}/end`);
  expect(ended.ok()).toBeTruthy();
  await expect(page.locator(".vote-chip-button")).toHaveCount(0, { timeout: 10_000 });
  // Fitted, the compact counter is the number alone; its name still says it is the total.
  await expect(page.locator(".vote-chip")).toHaveAttribute("aria-label", "Final vote count: 0");
  await expect(page.locator(".vote-board-bar")).toContainText("Voting is over");
});

test("the quota ends at the number of objects, in the window and in the room (UX-119)", async ({ page }) => {
  const account = await freshBoard(page, "vote-quota", { template: "empty" });
  const ids = [];
  for (let n = 0; n < 3; n++) {
    ids.push(await seedNote(page, account.boardId, { x: 230 * n - 230, y: 0 }, undefined, `Option ${n}`));
  }
  await expect.poll(() => objectCount(page, "sticky_note")).toBe(3);
  const panel = page.getByRole("dialog", { name: "Voting session" });
  const more = panel.getByRole("button", { name: "More votes" });
  const value = panel.locator(".vote-stepper-value");
  const openVoting = async () => {
    await openFacilitation(page);
    await page.getByRole("menuitem", { name: /Voting/ }).click();
  };

  // Nothing is selected yet: there is nothing to count the votes against.
  await openVoting();
  await expect(more).toBeDisabled();
  await page.keyboard.press("Escape");

  const pick = async (id: string, key?: "Shift") => {
    const at = await screenOf(page, id);
    if (key) await page.keyboard.down(key);
    await page.mouse.click(at.x, at.y);
    if (key) await page.keyboard.up(key);
  };
  await pick(ids[0]!);
  await pick(ids[1]!, "Shift");
  await pick(ids[2]!, "Shift");
  await openVoting();
  await expect(value).toHaveText("3");
  await expect(more).toBeDisabled();
  await expect(panel).toContainText("no more votes than objects");

  // Fewer objects after the number was chosen, then more of them again.
  await pick(ids[0]!, "Shift");
  await expect(value).toHaveText("2");
  await pick(ids[0]!, "Shift");
  await expect(value).toHaveText("3");

  await panel.getByRole("button", { name: "Start voting" }).click();
  const bar = page.locator(".vote-board-bar");
  await expect(bar).toContainText("you have 3 of 3");

  // An object deleted during the vote has no "+": nobody is promised a vote for it.
  const remove = async (id: string) => {
    const removed = await page.request.post(`/api/boards/${account.boardId}/commands`, {
      headers: { "Idempotency-Key": `quota-${id}` },
      data: { command: "board.item.delete", input: { id } },
    });
    expect(removed.ok(), await removed.text()).toBeTruthy();
  };
  await remove(ids[1]!);
  await expect(bar).toContainText("you have 2 of 2");
  await expect(panel).toContainText("You have 2 of 2 votes left");
  await expect(panel).toContainText("2 votes per person");

  // Nor when none is left, for a person who opens the room after that too.
  await remove(ids[0]!);
  await remove(ids[2]!);
  await expect(bar).toContainText("you have 0 of 0");
  await page.reload();
  await expect(bar).toContainText("you have 0 of 0");
});

test("a session stops offering votes the moment its deadline passes", async ({ page }) => {
  const account = await freshBoard(page, "vote-deadline");
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: {
      objectIds: [objectId],
      votesPerSubject: 2,
      minutes: null,
      anonymous: true,
      endsAt: new Date(Date.now() + 4_000).toISOString(),
    },
  });
  expect(created.ok()).toBeTruthy();

  await expect(page.locator(".vote-chip")).toHaveCount(1, { timeout: 10_000 });
  // The clock is the record: no facilitator press, no reload, no camera move.
  await expect(page.locator(".vote-chip-button")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".vote-board-bar")).toContainText("Voting is over");
});

test("an open vote names who voted once it ends", async ({ page }) => {
  const account = await freshBoard(page, "vote-open", { user: "Alice" });
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 2, minutes: 10, anonymous: false },
  });
  expect(created.status()).toBe(201);
  const sessionId = (await created.json()).session.id as string;

  // Consent in words before the first vote, no names while the count is live.
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  const panel = page.getByRole("dialog", { name: "Voting session" });
  await expect(panel).toContainText("This is an open vote");
  await expect(panel.locator(".vote-voters")).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();
  await page.locator(".vote-chip").first().getByRole("button", { name: /Vote for/ }).click();
  await expect(page.locator(".vote-board-bar")).toContainText("voters are visible");

  await page.request.post(`/api/vote-sessions/${sessionId}/end`);
  await page.locator(".vote-board-bar").click();
  const row = panel.getByRole("button", { name: /Who voted/ });
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row).toHaveAttribute("aria-expanded", "false");
  // The summary names the same person once, with what they spent and how widely.
  await expect(panel.locator(".vote-summary")).toContainText("Alice");

  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".vote-voters")).toContainText("Alice");
  await expect(panel.locator(".vote-voters")).toContainText("1 vote");
  // The published card is what travels: places and votes, never names.
  await expect(panel.locator(".vote-preview-card")).not.toContainText("Alice");
});

test("a vote started while the timer runs follows the timer", async ({ page }) => {
  await freshBoard(page, "vote-timer");
  await addSticky(page);
  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Timer/ }).click();
  await page.getByRole("button", { name: "5 min", exact: true }).click();

  await openFacilitation(page);
  await page.getByRole("menuitem", { name: /Voting/ }).click();
  await expect(page.locator(".vote-timer-note")).toContainText("ends with the timer");
  // One clock: the session takes the timer's deadline, it does not get a second one.
  await expect(page.getByRole("radio", { name: /With the timer/ })).toBeChecked();
});

test("one person follows another, and the followed person can stop it", async ({
  page,
  browser,
}) => {
  const account = await freshBoard(page, "follow", { user: "Alice" });
  const state = await page.context().storageState();
  const other = await browser.newContext({ storageState: state, locale: "en-US" });
  const bob = await other.newPage();
  await openBoard(bob, account.slug, { user: "Bob" });

  await expect(page.locator(".peer")).toHaveCount(2);
  await bob.locator(".peer:not(.self)").click();
  await bob.getByRole("button", { name: "Follow Alice", exact: true }).click();
  await expect(bob.locator(".follow-pill")).toContainText("Following Alice");
  await openPeople(page);
  await expect(page.locator(".follow-counter")).toContainText("1");

  await page.locator(".follow-counter").click();
  await page.getByRole("button", { name: "Stop everyone" }).click();
  await expect(bob.locator(".follow-pill")).toHaveCount(0);
  await expect(bob.locator(".canvas-notice")).toContainText("stopped your follow");

  await other.close();
});

test("the counter sits inside its object, never moves the board and names my vote", async ({
  page,
}) => {
  const account = await freshBoard(page, "vote-chip");
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 1, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);

  const chip = page.locator(".vote-chip").first();
  await expect(chip).toBeVisible();

  // Fitted, the note is too small on screen for the full counter: the number and the "+"
  // stay, the words go, and the pill is the 24 px minimum target (ADR-235).
  await expect(chip).toHaveClass(/compact/);
  expect((await chip.boundingBox())!.height).toBe(24);
  await expect(chip.getByRole("button", { name: /Vote for/ })).toBeVisible();

  // Zoomed in, the note has room for the full counter with both words (ADR-366 §5).
  await zoomInTo(page, 1);
  await expect(chip).not.toHaveClass(/compact/);

  // §10.3: the same 8 px inside the object's bottom-right, in the object's own frame.
  // Polled: switching form changes the measured size, and placement follows on the next frame.
  const measure = () => page.evaluate((id) => {
    const probe = window as unknown as {
      __remo: {
        camera: { x: number; y: number; zoom: number };
        viewport: { width: number; height: number };
        widgets: Array<{ id: string; x: number; y: number; width: number; height: number }>;
      };
    };
    const state = probe.__remo;
    const element = document.querySelector<HTMLElement>(".vote-chip")!;
    const rect = element.getBoundingClientRect();
    const wrap = document.querySelector<HTMLElement>(".canvas-wrap")!.getBoundingClientRect();
    const widget = state.widgets.find((row) => row.id === id)!;
    const { camera, viewport } = state;
    const right = (widget.x + widget.width / 2 - camera.x) * camera.zoom + viewport.width / 2;
    const bottom = (widget.y + widget.height / 2 - camera.y) * camera.zoom + viewport.height / 2;
    return {
      rightGap: right - (rect.left - wrap.left + rect.width),
      bottomGap: bottom - (rect.top - wrap.top + rect.height),
      height: rect.height,
      inside:
        rect.left >= wrap.left && rect.top >= wrap.top && rect.right <= wrap.right && rect.bottom <= wrap.bottom,
    };
  }, objectId);
  await expect.poll(async () => Math.abs((await measure()).rightGap - 8) <= 1).toBe(true);
  const geometry = await measure();
  expect(geometry.height).toBe(32);
  expect(Math.abs(geometry.rightGap - 8)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.bottomGap - 8)).toBeLessThanOrEqual(1);
  expect(geometry.inside, "the counter stays inside the canvas").toBe(true);

  // The sum and my own vote are two facts: the number stays the aggregate, the word says mine.
  const before = await page.evaluate(() => {
    const probe = window as unknown as {
      __remo: { camera: unknown; selectedIds: string[] };
    };
    return { camera: probe.__remo.camera, selected: probe.__remo.selectedIds };
  });
  await chip.getByRole("button", { name: /Vote for/ }).click();
  await expect(chip).toHaveClass(/mine/);
  await expect(chip.locator(".vote-chip-count")).toHaveText("1");
  await expect(chip.locator(".vote-chip-caption")).toHaveText("· yours");
  await expect(chip).toHaveAttribute("aria-label", "Votes for this object: 1. Your vote: 1");
  // The vote is cast on the object, not by moving the view or selecting something.
  const after = await page.evaluate(() => {
    const probe = window as unknown as {
      __remo: { camera: unknown; selectedIds: string[] };
    };
    return { camera: probe.__remo.camera, selected: probe.__remo.selectedIds };
  });
  expect(after.camera).toEqual(before.camera);
  expect(after.selected).toEqual(before.selected);

  // With the one vote spent, "+" stays in place, disabled, and says why.
  const plus = chip.getByRole("button", { name: /Vote for/ });
  await expect(plus).toBeDisabled();
  await expect(plus).toHaveAttribute("title", "You already voted for this object");
  await expect(chip.getByRole("button", { name: /Take back/ })).toBeEnabled();
});

test("a spent budget disables the plus on every other object", async ({ page }) => {
  const account = await freshBoard(page, "vote-budget");
  const ids = await page.evaluate(() =>
    (
      window as unknown as { __remo: { widgets: Array<{ id: string; type: string }> } }
    ).__remo.widgets
      .filter((widget) => widget.type === "card")
      .slice(0, 2)
      .map((widget) => widget.id),
  );
  expect(ids).toHaveLength(2);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ids, votesPerSubject: 1, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);

  const chips = page.locator(".vote-chip");
  await expect(chips).toHaveCount(2, { timeout: 10_000 });
  const first = chips.nth(0);
  const second = chips.nth(1);
  await expect(first.locator(".vote-chip-count")).toHaveText("0");
  await expect(second.locator(".vote-chip-count")).toHaveText("0");
  await expect(second.getByRole("button", { name: /Vote for/ })).toBeEnabled();

  await first.getByRole("button", { name: /Vote for/ }).click();
  await expect(first.locator(".vote-chip-count")).toHaveText("1");
  await expect(first).toHaveClass(/mine/);
  // Nothing left to give: the other object keeps its "+" but cannot use it.
  const other = second.getByRole("button", { name: /Vote for/ });
  await expect(other).toBeDisabled();
  await expect(other).toHaveAttribute("title", "No votes left");

  // Taking the vote back restores the budget everywhere.
  await first.getByRole("button", { name: /Take back/ }).click();
  await expect(first.locator(".vote-chip-count")).toHaveText("0");
  await expect(second.getByRole("button", { name: /Vote for/ })).toBeEnabled();
});

test("a touch screen gets a 44 px target and keeps the counter a compact pill", async ({
  page,
  browser,
}) => {
  const account = await freshBoard(page, "vote-touch", { user: "Alice" });
  const state = await page.context().storageState();
  const touch = await browser.newContext({
    storageState: state,
    locale: "en-US",
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
  });
  const tablet = await touch.newPage();
  await openBoard(tablet, account.slug, { user: "Alice" });
  const ids = await tablet.evaluate(() =>
    (
      window as unknown as { __remo: { widgets: Array<{ id: string; type: string; title?: string }> } }
    ).__remo.widgets
      // The card nearest the middle: it is still on the screen when the room is zoomed in.
      .filter((widget) => widget.type === "card" && widget.title === "Run the retrospective")
      .slice(0, 1)
      .map((widget) => widget.id),
  );
  const created = await tablet.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: ids, votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);

  const chip = tablet.locator(".vote-chip").first();
  await expect(chip).toBeVisible({ timeout: 10_000 });
  // A card of 88×25 px has no room for 44 px: the counter stays inside it (ADR-366 §5).
  expect((await chip.boundingBox())!.height).toBeLessThanOrEqual(24);
  await zoomInTo(tablet, 0.7);
  await expect.poll(async () => (await chip.boundingBox())!.height).toBe(44);
  const sizes = await chip.evaluate((element) => {
    const button = element.querySelector<HTMLElement>(".vote-chip-button")!;
    const pill = element.getBoundingClientRect();
    const target = button.getBoundingClientRect();
    return { target: { width: target.width, height: target.height }, pill: { width: pill.width, height: pill.height } };
  });
  // Macro demand: a thumb needs 44 px, and the counter stays one compact line.
  expect(sizes.target.width).toBeGreaterThanOrEqual(44);
  expect(sizes.target.height).toBeGreaterThanOrEqual(44);
  expect(sizes.pill.height).toBe(44);
  expect(sizes.pill.width).toBeLessThan(220);

  await touch.close();
});

test("a vote chip stays under an open object panel", async ({ page }) => {
  const account = await freshBoard(page, "vote-layers", { template: "empty" });
  const objectId = await addSticky(page);
  const created = await page.request.post(`/api/boards/${account.boardId}/vote-sessions`, {
    data: { objectIds: [objectId], votesPerSubject: 2, minutes: 10, anonymous: true },
  });
  expect(created.status()).toBe(201);

  const chip = page.locator(".vote-chip").first();
  await expect(chip).toBeVisible({ timeout: 10_000 });
  const bar = page.getByRole("toolbar", { name: "Object properties" });
  await expect(bar).toBeVisible();

  // The counter is the social layer; the object panel is a panel. A panel always wins
  // (ADR-139), so the chip's "+" can never sit above the window a person is using.
  const layers = await page.evaluate(() => {
    const z = (selector: string) =>
      Number(getComputedStyle(document.querySelector(selector)!).zIndex);
    return { chip: z(".vote-chip"), panel: z(".sticky-bar") };
  });
  expect(layers.chip).toBeLessThan(layers.panel);
});
