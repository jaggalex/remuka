import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import {
  addSticky, freshBoard, openBoard, openBoardMenu, openComments, seedConnector, seedNote, setAccountLanguage, type Account,
} from "./helpers";

/**
 * What ⌘Z takes back, and what a window promises about it (ADR-361).
 *
 * Every case reads the document: a window that says «can be undone» is checked by undoing,
 * and one that says «cannot» by proving that the canvas stays as it was.
 */

interface ProbeWidget {
  id: string; type: string; x: number; y: number; width: number; height: number; text: string; fileId?: string | null;
}
type Probe = { __remo: { widgets: ProbeWidget[]; selectedIds: string[] } };

const widgets = (page: Page) => page.evaluate(() => (window as unknown as Probe).__remo.widgets);
const texts = async (page: Page) =>
  (await widgets(page)).filter((widget) => widget.type === "sticky_note").map((widget) => widget.text).sort();
const images = async (page: Page) =>
  (await widgets(page)).filter((widget) => widget.type === "image")
    .map(({ fileId, width, height }) => ({ fileId, width, height }));
const undoButton = (page: Page) => page.getByRole("button", { name: /^(?:Undo|Отменить) \(⌘Z\)$/ });

/** The bare canvas under the header, away from the seeded objects and the panels. */
async function clickEmpty(page: Page) {
  const box = (await page.locator(".layer.overlay").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.88);
}

async function typeSticky(page: Page, text: string) {
  await page.getByRole("button", { name: /^(?:Sticky note|Стикер)$/ }).click();
  await page.locator(".inline-editor").fill(text);
  await page.keyboard.press("Escape");
  await expect(page.locator(".inline-editor")).toHaveCount(0);
  await expect.poll(() => texts(page)).toContain(text);
}

/** A second person with their own account and the right to edit this room. */
async function secondEditor(page: Page, browser: Browser, account: Account): Promise<Page> {
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin, locale: "en-US" });
  const email = `e2e-editor-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
  const registered = await context.request.post("/api/auth/register", {
    data: { email, password: "e2e-password-123", name: "Editor" },
  });
  const { user } = (await registered.json()) as { user: { id: string } };
  const invite = await page.request.post(`/api/orgs/${account.orgId}/invitations`, { data: { email } });
  const { url } = (await invite.json()) as { url: string };
  await context.request.post("/api/invitations/accept", { data: { token: new URL(url).searchParams.get("invite") } });
  const granted = await page.request.post(`/api/boards/${account.boardId}/grants`, {
    data: { subjectType: "user", subjectId: user.id, role: "editor" },
  });
  expect(granted.ok(), await granted.text()).toBeTruthy();
  const second = await context.newPage();
  await openBoard(second, account.slug, { user: "Editor" });
  return second;
}

async function makePng(page: Page, width: number, height: number): Promise<Buffer> {
  const bytes = await page.evaluate(async ([width, height]) => {
    const canvas = document.createElement("canvas");
    canvas.width = width!;
    canvas.height = height!;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#3366cc";
    ctx.fillRect(0, 0, width!, height!);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, [width, height]);
  return Buffer.from(bytes);
}

async function choose(page: Page, button: Locator, files: Array<[string, Buffer]>) {
  const chooser = page.waitForEvent("filechooser");
  await button.click();
  await (await chooser).setFiles(files.map(([name, buffer]) => ({ name, mimeType: "image/png", buffer })));
}
const imageTool = (page: Page) => page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Image" });

/* ------------------------------------------------------ UX-012: deleting -- */

for (const lang of ["en", "ru"] as const) {
  test(`the delete window promises ⌘Z and ⌘Z keeps the promise (${lang})`, async ({ page }) => {
    const account = await freshBoard(page, `undo-delete-${lang}`, { template: "empty" });
    if (lang === "ru") {
      await setAccountLanguage(page, "ru");
      await page.reload();
      await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    }
    const left = await seedNote(page, account.boardId, { x: -200, y: -60 }, { width: 160, height: 160 }, "A");
    const right = await seedNote(page, account.boardId, { x: 200, y: -60 }, { width: 160, height: 160 }, "B");
    await seedConnector(page, account.boardId, left, right);
    await expect.poll(async () => (await widgets(page)).length).toBe(3);
    const before = await widgets(page);
    const promise = lang === "ru" ? "Отменить можно через ⌘Z." : "You can undo this with ⌘Z.";
    const lie = /нельзя отменить|cannot be undone/i;

    const canvas = (await page.locator(".layer.overlay").boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width * 0.35, canvas.y + canvas.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width * 0.65, canvas.y + canvas.height * 0.7, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as unknown as Probe).__remo.selectedIds.length)).toBeGreaterThan(1);
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(promise);
    await expect(dialog).not.toContainText(lie);
    // Escape keeps everything; the second time it is confirmed from the keyboard.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await widgets(page)).toHaveLength(3);
    await page.keyboard.press("Delete");
    await dialog.getByRole("button", { name: lang === "ru" ? "Удалить" : "Delete", exact: true }).press("Enter");
    await expect.poll(async () => (await widgets(page)).length).toBe(0);

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await widgets(page)).map((widget) => widget.id).sort())
      .toEqual(before.map((widget) => widget.id).sort());
    expect(await texts(page)).toEqual(["A", "B"]);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await widgets(page)).length).toBe(0);
  });
}

/* ------------------------------------------- UX-112: deleting a comment -- */

for (const way of ["keyboard", "button"] as const) {
  test(`undo after deleting a comment leaves the canvas alone and says why (${way})`, async ({ page, browser }) => {
    const account = await freshBoard(page, `undo-comment-${way}`, { template: "empty" });
    await typeSticky(page, "First");
    await typeSticky(page, "Second");
    const posted = await page.request.post(`/api/boards/${account.boardId}/comments`, {
      data: { anchor: { kind: "point", x: 0, y: -260 }, body: "Mine" },
    });
    const { thread } = (await posted.json()) as { thread: { id: string } };
    const second = await secondEditor(page, browser, account);
    const replied = await second.request.post(
      `/api/boards/${account.boardId}/comments/${thread.id}/replies`, { data: { body: "Theirs" } });
    expect(replied.ok(), await replied.text()).toBeTruthy();

    await openComments(page);
    const panel = page.locator(".comments-panel");
    await expect(panel).toContainText("Theirs");
    const drop = panel.getByRole("button", { name: "Delete", exact: true }).first();
    const dialog = page.getByRole("alertdialog");
    await drop.click();
    await expect(dialog).toContainText("It cannot be brought back, not even with ⌘Z.");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(drop).toBeFocused();
    await drop.click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel).toContainText("Comment deleted");

    const undo = async () => {
      if (way === "button") return undoButton(page).click();
      await clickEmpty(page);
      await page.keyboard.press("ControlOrMeta+z");
    };
    await undo();
    await expect(page.getByText("A deleted comment cannot be brought back. The next ⌘Z undoes your edit in the room.")).toBeVisible();
    expect(await texts(page)).toEqual(["First", "Second"]);
    // The next press is the canvas again, and redo returns exactly that edit.
    await undo();
    await expect.poll(() => texts(page)).not.toEqual(["First", "Second"]);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => texts(page)).toEqual(["First", "Second"]);
    // The thread and the other person's reply are where they were, once each.
    const { threads } = (await (await page.request.get(`/api/boards/${account.boardId}/comments`)).json()) as {
      threads: Array<{ comments: Array<{ body: string; deletedAt: string | null }> }>;
    };
    expect(threads).toHaveLength(1);
    expect(threads[0]!.comments.map((comment) => [comment.body, Boolean(comment.deletedAt)]))
      .toEqual([["", true], ["Theirs", false]]);
    await second.context().close();
  });
}

test("a refused comment deletion leaves undo to the canvas", async ({ page }) => {
  const account = await freshBoard(page, "undo-comment-refused", { template: "empty" });
  await typeSticky(page, "First");
  await page.request.post(`/api/boards/${account.boardId}/comments`, {
    data: { anchor: { kind: "point", x: 0, y: -260 }, body: "Mine" },
  });
  await openComments(page);
  await page.route("**/comment-messages/**", (route) => route.fulfill({ status: 500, json: { error: "nope" } }));
  await page.locator(".comments-panel").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.locator(".comments-panel .auth-error")).toBeVisible();
  await clickEmpty(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => texts(page)).not.toContain("First");
});

/* --------------------------- UX-188: a comment written, answered, resolved -- */

const SENT = "The comment is already sent, and ⌘Z does not take it back. You can delete it in the Comments panel. The next ⌘Z undoes your edit in the room.";
const STATUS = "⌘Z does not change the status of a discussion. You can resolve or reopen it in the Comments panel. The next ⌘Z undoes your edit in the room.";

test("undo after writing, answering or resolving a comment leaves the canvas alone and says why", async ({ page }) => {
  const account = await freshBoard(page, "undo-comment-sent", { template: "empty" });
  await typeSticky(page, "First");
  await openComments(page);
  const panel = page.locator(".comments-panel");
  const write = async (body: string) => {
    await panel.getByRole("button", { name: "New comment" }).click();
    const box = (await page.locator(".layer.overlay").boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await page.getByRole("dialog").locator("textarea").fill(body);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(panel).toContainText(body);
  };
  // The sticky note is selected, so its comment would go to it; the canvas is meant here.
  await clickEmpty(page);

  // The button and the keyboard are one path: the button answers for the first comment.
  await write("One");
  await undoButton(page).click();
  await expect(page.getByText(SENT)).toBeVisible();
  expect(await texts(page)).toEqual(["First"]);
  await undoButton(page).click();
  await expect.poll(() => texts(page)).not.toEqual(["First"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => texts(page)).toEqual(["First"]);

  // A reply and a status in a row ask for one press, and the word is about the last of them.
  await panel.locator(".comment-reply textarea").fill("Two");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.locator(".comment-reply textarea")).toHaveValue("");
  await panel.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(panel.getByRole("tab", { name: "Resolved · 1" })).toBeVisible();
  await clickEmpty(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByText(STATUS)).toBeVisible();
  expect(await texts(page)).toEqual(["First"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => texts(page)).not.toEqual(["First"]);

  // The discussion is where it was.
  const { threads } = (await (await page.request.get(`/api/boards/${account.boardId}/comments`)).json()) as {
    threads: Array<{ resolvedAt: string | null; comments: Array<{ body: string }> }>;
  };
  expect(threads.map((thread) => [Boolean(thread.resolvedAt), thread.comments.map((comment) => comment.body)]))
    .toEqual([[true, ["One", "Two"]]]);
});

test("a comment the server refused leaves undo to the canvas", async ({ page }) => {
  const account = await freshBoard(page, "undo-comment-unsent", { template: "empty" });
  await typeSticky(page, "First");
  await page.request.post(`/api/boards/${account.boardId}/comments`, {
    data: { anchor: { kind: "point", x: 0, y: -260 }, body: "Mine" },
  });
  await openComments(page);
  await page.locator(".comments-thread").getByText("Mine").click();
  await page.route("**/comments/*/replies", (route) => route.fulfill({ status: 500, json: { error: "nope" } }));
  await page.locator(".comment-reply textarea").fill("Lost");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comments-panel .auth-error")).toBeVisible();
  await clickEmpty(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => texts(page)).not.toContain("First");
});

/* ------------------------------------------------------ UX-096: pictures -- */

test("uploading and replacing a picture are ordinary steps of undo, for both people", async ({ page, browser }) => {
  const account = await freshBoard(page, "undo-image", { template: "empty" });
  const second = await secondEditor(page, browser, account);
  await choose(page, imageTool(page), [["one.png", await makePng(page, 320, 200)]]);
  await expect.poll(() => images(page), { timeout: 20_000 }).toHaveLength(1);
  await expect(undoButton(page)).toBeEnabled();
  const [first] = await images(page);
  // Somebody else's note must survive every undo below.
  await seedNote(second, account.boardId, { x: 500, y: 300 }, { width: 120, height: 120 }, "Theirs");
  await expect.poll(() => texts(page)).toEqual(["Theirs"]);

  await clickEmpty(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => images(page)).toEqual([]);
  await expect.poll(() => images(second)).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => images(second)).toEqual([first]);

  // The file is still served: the object that came back is a picture, not a grey box.
  const served = await second.request.get(`/api/files/${first!.fileId}/w256?board=${account.boardId}`);
  expect(served.status()).toBe(200);

  await page.mouse.click(...(await centreOf(page, "image")));
  const bar = page.getByRole("toolbar", { name: "Image", exact: true });
  await choose(page, bar.getByRole("button", { name: "Replace" }), [["two.png", await makePng(page, 200, 300)]]);
  await expect.poll(async () => (await images(page))[0]?.fileId).not.toBe(first!.fileId);
  const [replaced] = await images(page);
  expect(replaced).toMatchObject({ width: 320, height: 480 });

  await clickEmpty(page);
  await expect(undoButton(page)).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => images(page)).toEqual([first]);
  await expect.poll(() => images(second)).toEqual([first]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => images(second)).toEqual([replaced]);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => images(second)).toEqual([]);
  expect(await texts(second)).toEqual(["Theirs"]);
  await second.context().close();
});

/** Hold everything this page's room socket carries, both ways, by `delay.ms`. */
async function slowSocket(page: Page) {
  const delay = { ms: 0 };
  await page.routeWebSocket((url) => !url.search.includes("token=") && url.pathname !== "/", (socket) => {
    const server = socket.connectToServer();
    const later = (send: (message: string | Buffer) => void) => {
      let queue = Promise.resolve();
      return (message: string | Buffer) => {
        const due = Date.now() + delay.ms;
        queue = queue.then(() => new Promise<void>((done) => { setTimeout(done, Math.max(0, due - Date.now())); }))
          .then(() => send(message)).catch(() => {});
      };
    };
    socket.onMessage(later((message) => server.send(message)));
    server.onMessage(later((message) => socket.send(message)));
  });
  await page.reload();
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  return delay;
}

/** Every file the only picture of the room has shown, in order; null while there is none. */
const watchFiles = (page: Page) => page.evaluate(() => {
  const seen: Array<string | null> = [];
  Object.assign(window, { __files: seen });
  const { port1, port2 } = new MessageChannel();
  const look = () => {
    const file = (window as unknown as Probe).__remo.widgets.find((widget) => widget.type === "image")?.fileId ?? null;
    if (seen.length === 0 || seen.at(-1) !== file) seen.push(file);
    port2.postMessage(0);
  };
  port1.onmessage = look;
  look();
});
const shownFiles = (page: Page) => page.evaluate(() => (window as unknown as { __files: Array<string | null> }).__files);

const peerEdits = {
  move: async (page: Page) => {
    const [x, y] = await centreOf(page, "image");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y + 60, { steps: 3 });
    await page.mouse.up();
  },
  delete: async (page: Page) => {
    await page.mouse.click(...(await centreOf(page, "image")));
    await page.keyboard.press("Delete");
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  },
  lock: async (page: Page) => {
    await page.mouse.click(...(await centreOf(page, "image")));
    await page.keyboard.press("ControlOrMeta+Shift+l");
  },
};
/** Has the edit held on this page? */
const peerEditHeld = {
  move: async (page: Page) => (await widgets(page)).find((widget) => widget.type === "image")?.x !== 0,
  delete: async (page: Page) => (await images(page)).length === 0,
  lock: async (page: Page) => {
    await clickEmpty(page);
    await page.mouse.click(...(await centreOf(page, "image")), { button: "right" });
    const unlock = page.getByRole("menuitem", { name: /^Unlock/ });
    const held = await unlock.waitFor({ timeout: 3000 }).then(() => true, () => false);
    await page.keyboard.press("Escape");
    return held;
  },
};

for (const kind of ["upload", "replacement", "stopped upload"] as const) {
  for (const act of ["move", "delete", "lock"] as const) {
    test(`a peer sees one ${kind} once, and their ${act} right after it holds`, async ({ page, browser }) => {
      const account = await freshBoard(page, `undo-race-${act}`, { template: "empty" });
      const delay = await slowSocket(page);
      const second = await secondEditor(page, browser, account);
      if (kind === "replacement") {
        await choose(page, imageTool(page), [["one.png", await makePng(page, 320, 200)]]);
        await expect.poll(() => images(second), { timeout: 20_000 }).toHaveLength(1);
        await expect.poll(() => images(page)).toHaveLength(1);
        await expect(page.locator(".image-slot")).toHaveCount(0);
      }
      const before = (await images(second))[0]?.fileId ?? null;
      await watchFiles(second);
      // The owner of the upload hears of its object, and is heard, more than half a second late.
      delay.ms = 600;
      if (kind === "replacement") {
        await page.mouse.click(...(await centreOf(page, "image")));
        const bar = page.getByRole("toolbar", { name: "Image", exact: true });
        await choose(page, bar.getByRole("button", { name: "Replace" }), [["two.png", await makePng(page, 320, 210)]]);
      } else if (kind === "upload") {
        await choose(page, imageTool(page), [["one.png", await makePng(page, 320, 200)]]);
      } else {
        // Small to send and long to process: the bytes are out when ⌘Z is pressed.
        await choose(page, imageTool(page), [["slow.png", await makePng(page, 6000, 4000)]]);
        await expect(page.locator(".image-slot")).toHaveCount(1);
        await page.keyboard.press("ControlOrMeta+z");
        await expect(page.locator(".image-slot")).toHaveCount(0);
      }
      await second.waitForFunction((before) => {
        const file = (window as unknown as Probe).__remo.widgets.find((widget) => widget.type === "image")?.fileId;
        return file && file !== before;
      }, before, { timeout: 20_000, polling: 20 });
      const after = (await images(second))[0]!.fileId;
      await peerEdits[act](second);

      await page.waitForTimeout(3000);
      expect(await shownFiles(second)).toEqual(act === "delete" ? [before, after, null] : [before, after]);
      expect(await peerEditHeld[act](second)).toBe(true);
      expect(await peerEditHeld[act](page)).toBe(true);
      await second.context().close();
    });
  }
}

test("a peer sees an upload and a replacement appear once each", async ({ page, browser }) => {
  const account = await freshBoard(page, "undo-once", { template: "empty" });
  const second = await secondEditor(page, browser, account);
  await watchFiles(second);
  await choose(page, imageTool(page), [["one.png", await makePng(page, 320, 200)]]);
  await expect.poll(() => images(page), { timeout: 20_000 }).toHaveLength(1);
  await expect(page.locator(".image-slot")).toHaveCount(0);
  const first = (await images(page))[0]!.fileId;
  await page.mouse.click(...(await centreOf(page, "image")));
  const bar = page.getByRole("toolbar", { name: "Image", exact: true });
  await choose(page, bar.getByRole("button", { name: "Replace" }), [["two.png", await makePng(page, 320, 210)]]);
  await expect.poll(async () => (await images(page))[0]?.fileId, { timeout: 20_000 }).not.toBe(first);
  await page.waitForTimeout(1500);
  expect(await shownFiles(second)).toEqual([null, first, (await images(page))[0]!.fileId]);
  await second.context().close();
});

test("replacing a picture with the same file leaves no empty step", async ({ page }) => {
  await freshBoard(page, "undo-same-file", { template: "empty" });
  await typeSticky(page, "Before");
  await clickEmpty(page);
  const same = await makePng(page, 320, 200);
  await choose(page, imageTool(page), [["one.png", same]]);
  await expect.poll(() => images(page), { timeout: 20_000 }).toHaveLength(1);
  await expect(page.locator(".image-slot")).toHaveCount(0);
  await page.mouse.click(...(await centreOf(page, "image")));
  const place = async () => (await widgets(page)).filter(({ type }) => type === "image").map(({ x }) => x);
  const places = [await place()];
  for (let i = 0; i < 2; i += 1) {
    const [x, y] = await centreOf(page, "image");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(place).not.toEqual(places.at(-1));
    places.push(await place());
  }
  const answered = page.waitForResponse((response) => /\/api\/boards\/[^/]+\/files$/.test(response.url()));
  const bar = page.getByRole("toolbar", { name: "Image", exact: true });
  await choose(page, bar.getByRole("button", { name: "Replace" }), [["one.png", same]]);
  expect((await answered).status()).toBe(201);
  await clickEmpty(page);
  for (const earlier of [places[1], places[0], []]) {
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(place).toEqual(earlier);
  }
  expect(await texts(page)).toEqual(["Before"]);
});

test("one drop of several files is one step", async ({ page }) => {
  await freshBoard(page, "undo-batch", { template: "empty" });
  await typeSticky(page, "Before");
  await choose(page, imageTool(page), [
    ["a.png", await makePng(page, 120, 80)], ["b.png", await makePng(page, 121, 80)], ["c.png", await makePng(page, 122, 80)],
  ]);
  await expect.poll(async () => (await images(page)).length, { timeout: 20_000 }).toBe(3);
  await expect(page.locator(".image-slot")).toHaveCount(0);
  await clickEmpty(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => images(page)).toEqual([]);
  expect(await texts(page)).toEqual(["Before"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await images(page)).length).toBe(3);
});

for (const way of ["paste", "drop"] as const) {
  test(`a picture from a ${way} is one step`, async ({ page }) => {
    await freshBoard(page, `undo-${way}`, { template: "empty" });
    const png = Array.from(await makePng(page, 120, 90));
    await page.evaluate(({ png, way }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(png)], "in.png", { type: "image/png" }));
      if (way === "paste") {
        // Firefox gives a scripted ClipboardEvent an empty clipboard, whatever it was built with.
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: transfer });
        window.dispatchEvent(event);
        return;
      }
      const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
      const init = { dataTransfer: transfer, bubbles: true, cancelable: true,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      for (const type of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(type, init));
    }, { png, way });
    await expect.poll(async () => (await images(page)).length, { timeout: 20_000 }).toBe(1);
    await expect(page.locator(".image-slot")).toHaveCount(0);
    await clickEmpty(page);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => images(page)).toEqual([]);
  });
}

test("undo during an upload stops it and keeps the edit made before", async ({ page }) => {
  await freshBoard(page, "undo-uploading", { template: "empty" });
  await typeSticky(page, "Before");
  // A flat 24-megapixel picture is a small file the server works on for a second or more:
  // the bytes are out, the object is not there yet, and nothing in the network is faked.
  await clickEmpty(page);
  await choose(page, imageTool(page), [["slow.png", await makePng(page, 6000, 4000)]]);
  await expect(page.locator(".image-slot")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".image-slot")).toHaveCount(0);
  expect(await texts(page)).toEqual(["Before"]);
  // The server still finishes a body it already has; the picture must not stay.
  await page.waitForTimeout(8000);
  expect(await images(page)).toEqual([]);
  expect(await texts(page)).toEqual(["Before"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => texts(page)).not.toContain("Before");
});

test("a failed upload leaves nothing to undo", async ({ page }) => {
  await freshBoard(page, "undo-failed", { template: "empty" });
  await page.route("**/api/boards/*/files", (route) => route.fulfill({ status: 503, json: { error: "SERVER_BUSY" } }));
  await choose(page, imageTool(page), [["bad.png", await makePng(page, 320, 200)]]);
  await expect(page.locator(".image-slot.is-error")).toHaveCount(1);
  await expect(undoButton(page)).toBeDisabled();
  // Retry is a new step.
  await page.unroute("**/api/boards/*/files");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.poll(async () => (await images(page)).length, { timeout: 20_000 }).toBe(1);
  await expect(undoButton(page)).toBeEnabled();
});

/* ------------------------------------------- UX-120: replacing the room -- */

for (const way of ["menu", "palette"] as const) {
  test(`replacing the room asks for a template and names it (${way})`, async ({ page }) => {
    await freshBoard(page, `replace-${way}`, { template: "empty" });
    // The template added last must not become the hidden choice of the next replacement.
    await openBoardMenu(page, "more");
    await page.getByRole("menuitem", { name: /^Templates…/ }).click();
    await page.locator(".topbar-template").nth(1).click();
    await expect.poll(async () => (await widgets(page)).length).toBeGreaterThan(1);
    await addSticky(page);
    const mine = await widgets(page);

    const open = async () => {
      if (way === "menu") {
        await openBoardMenu(page, "more");
        await page.getByRole("menuitem", { name: /^Replace room/ }).click();
        return;
      }
      await clickEmpty(page);
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("Replace room");
      await page.getByRole("option", { name: /Replace room/ }).first().click();
    };
    await open();
    const list = page.getByRole("dialog", { name: "Replace the room" });
    await expect(list).toContainText("It takes the place of everything in the room now.");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    // Leaving the list changes nothing.
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    expect(await widgets(page)).toHaveLength(mine.length);

    await open();
    await list.getByRole("button", { name: "Story map" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Replace the room with “Story map”?" });
    await expect(dialog).toContainText("This cannot be undone, not even with ⌘Z.");
    await expect(dialog).toContainText("save a backup first");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    if (way === "menu") await expect(page.locator(".board-title-button")).toBeFocused();
    expect(await widgets(page)).toHaveLength(mine.length);

    await open();
    await list.getByRole("button", { name: "Story map" }).click();
    await dialog.getByRole("button", { name: "Replace", exact: true }).click();
    await expect.poll(async () => (await widgets(page)).some((widget) => widget.text === "Story map")).toBe(true);
    expect((await widgets(page)).some((widget) => widget.text === "Note")).toBe(false);
    await expect(undoButton(page)).toBeDisabled();
  });
}

test("the ?template= address never replaces a room that has something in it", async ({ page }) => {
  const account = await freshBoard(page, "replace-address", { template: "empty" });
  await addSticky(page);
  await page.goto(`/r/${account.slug}?lang=en&template=user-story-map-basic`);
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  await page.waitForTimeout(1500);
  expect(await texts(page)).toEqual(["Note"]);
  expect(await widgets(page)).toHaveLength(1);
});

async function centreOf(page: Page, type: string): Promise<[number, number]> {
  return page.evaluate((type) => {
    const { widgets, camera } = (window as unknown as { __remo: { widgets: ProbeWidget[]; camera: { x: number; y: number; zoom: number } } }).__remo;
    const widget = widgets.find((entry) => entry.type === type)!;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return [rect.left + rect.width / 2 + (widget.x - camera.x) * camera.zoom,
      rect.top + rect.height / 2 + (widget.y - camera.y) * camera.zoom] as [number, number];
  }, type);
}
