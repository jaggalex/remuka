import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { freshBoard, openBoard, register, seedConnector, seedObject, waitForBoardEditor } from "./helpers";

/**
 * Formatting survives entering and leaving the editor (ADR-038, ADR-358).
 *
 * The editor lies over the painted text, so it has to show the painter's weight and
 * typeface, and what it stores must be the person's own change: a mark that arrives from
 * somebody else while the editor is open is shown and is not typed over.
 */

const TEXT = "Один два три";

interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  href?: string;
}

interface Found {
  id: string;
  type: string;
  x: number;
  y: number;
  text: string;
  runs: Run[] | null;
  lines: Array<{ block?: string; runs: Run[] }> | null;
}

async function object(page: Page, id: string): Promise<Found> {
  await page.waitForFunction(
    (wanted) =>
      (window as unknown as { __remo?: { widgets?: Array<{ id: string }> } }).__remo?.widgets?.some(
        (entry) => entry.id === wanted,
      ),
    id,
  );
  return page.evaluate(
    (wanted) =>
      (window as unknown as { __remo: { widgets: Found[] } }).__remo.widgets.find(
        (entry) => entry.id === wanted,
      )!,
    id,
  );
}

/** `Один |два[b]| три`: the stored text with its marks, short enough to read in a failure. */
async function stored(page: Page, id: string): Promise<string> {
  const found = await object(page, id);
  const runs = found.runs ?? [{ text: found.text }];
  return runs
    .map((run) => {
      const marks = `${run.bold ? "b" : ""}${run.italic ? "i" : ""}${run.href ? "a" : ""}`;
      return marks ? `|${run.text}[${marks}]|` : run.text;
    })
    .join("")
    .replace(/\|\|/g, "|");
}

const editorOf = (page: Page) => page.locator(".inline-editor");

async function openEditorAt(page: Page, world: { x: number; y: number }): Promise<void> {
  const point = await page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: { camera: { x: number; y: number; zoom: number } } }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (x - camera.x) * camera.zoom,
      y: rect.top + rect.height / 2 + (y - camera.y) * camera.zoom,
    };
  }, world);
  await page.mouse.dblclick(point.x, point.y);
  await expect(editorOf(page)).toBeFocused();
}

async function openEditor(page: Page, id: string): Promise<void> {
  await openEditorAt(page, await object(page, id));
}

async function closeEditor(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(editorOf(page)).toHaveCount(0);
}

/** Select `word` in the open editor; an empty `word` with `at` places a caret. */
async function selectWord(page: Page, word: string, caret?: "before" | "after"): Promise<void> {
  await page.evaluate(
    ({ word, caret }) => {
      const root = document.querySelector(".inline-editor")!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const index = node.data.indexOf(word);
        if (index < 0) continue;
        const start = caret === "after" ? index + word.length : index;
        const end = caret === "before" ? index : index + word.length;
        window.getSelection()!.setBaseAndExtent(node, start, node, end);
        return;
      }
      throw new Error(`no "${word}" in the editor`);
    },
    { word, caret },
  );
}

const weightOf = (page: Page, word: string) =>
  page.evaluate((wanted) => {
    const walker = document.createTreeWalker(
      document.querySelector(".inline-editor")!,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      if ((walker.currentNode as Text).data.includes(wanted)) {
        return getComputedStyle(walker.currentNode.parentElement!).fontWeight;
      }
    }
    return null;
  }, word);

/** Selected text and the text before it: the caret as a person would describe it. */
const caretOf = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector(".inline-editor")!;
    const range = window.getSelection()!.getRangeAt(0);
    const before = document.createRange();
    before.setStart(root, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return { before: before.toString(), selected: range.toString() };
  });

const setDelta = (page: Page, id: string, delta: unknown) =>
  page.evaluate(
    ({ id, delta }) =>
      (window as unknown as { __remo: { setDelta: (id: string, delta: unknown) => void } }).__remo.setDelta(
        id,
        delta,
      ),
    { id, delta },
  );

async function room(
  page: Page,
  tag: string,
  input: Record<string, unknown>,
): Promise<{ id: string; slug: string; boardId: string }> {
  const { boardId, slug } = await register(page, tag);
  const id = await seedObject(page, boardId, {
    x: 0,
    y: 0,
    width: 320,
    height: 160,
    content: TEXT,
    ...input,
  });
  await openBoard(page, slug);
  await waitForBoardEditor(page);
  await object(page, id);
  return { id, slug, boardId };
}

/** A second window in the same room; closing it is the caller's `finally`. */
async function join(
  browser: Browser,
  page: Page,
  slug: string,
  id: string,
): Promise<{ peer: Page; context: BrowserContext }> {
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  const peer = await context.newPage();
  await openBoard(peer, slug);
  await waitForBoardEditor(peer);
  await object(peer, id);
  return { peer, context };
}

for (const type of ["text", "sticky_note", "shape"] as const) {
  test(`${type}: text above 24 px opens in its painted weight and ⌘B adds bold`, async ({ page }) => {
    const { id } = await room(page, `weight-${type}`, { type, style: { fontSize: 30 } });

    await openEditor(page, id);
    expect(await weightOf(page, "Один")).toBe("400");
    await selectWord(page, "два");
    await page.keyboard.press("ControlOrMeta+b");
    await expect(editorOf(page).locator("b")).toHaveText("два");
    expect(await weightOf(page, "два")).toBe("700");
    await closeEditor(page);
    await expect.poll(() => stored(page, id)).toBe("Один |два[b]| три");

    // Opened again, only the bold word is bold, and the same key takes it off.
    await openEditor(page, id);
    expect(await weightOf(page, "Один")).toBe("400");
    expect(await weightOf(page, "два")).toBe("700");
    await selectWord(page, "два");
    await page.keyboard.press("ControlOrMeta+b");
    await closeEditor(page);
    await expect.poll(() => stored(page, id)).toBe(TEXT);
  });
}

test("semibold text (heading, connector label) keeps the painter's 600 under ⌘B", async ({
  page,
}) => {
  const { id, boardId, slug } = await room(page, "weight-600", { type: "text" });
  await setDelta(page, id, [
    { insert: TEXT },
    { insert: "\n", attributes: { block: "h1" } },
    { insert: "строка" },
  ]);
  await openEditor(page, id);
  expect(await weightOf(page, "два")).toBe("600");
  await selectWord(page, "два");
  await page.keyboard.press("ControlOrMeta+b");
  // The painter draws a heading at 600 with or without the mark.
  await expect.poll(() => stored(page, id)).toContain("|два[b]|");
  expect(await weightOf(page, "два")).toBe("600");
  expect(await weightOf(page, "Один")).toBe("600");
  expect(await weightOf(page, "строка")).toBe("400");
  await closeEditor(page);

  const left = await seedObject(page, boardId, { type: "shape", x: -400, y: -300, width: 120, height: 80 });
  const right = await seedObject(page, boardId, { type: "shape", x: 400, y: -300, width: 120, height: 80 });
  const line = await seedConnector(page, boardId, left, right);
  // Opening again fits the line into the view.
  await openBoard(page, slug);
  await waitForBoardEditor(page);
  await object(page, line);
  await setDelta(page, line, [{ insert: "подпись" }]);
  // Off the middle: the line's own handles answer a double click there.
  await openEditorAt(page, { x: -170, y: -300 });
  expect(await weightOf(page, "подпись")).toBe("600");
});

test("a card title is edited at the weight it is painted with", async ({ page }) => {
  await freshBoard(page, "weight-card");
  await page.getByRole("button", { name: /^Add card in / }).first().click();
  await expect(editorOf(page)).toBeFocused();
  await page.keyboard.type("Карточка один");
  expect(await weightOf(page, "один")).toBe("600");
  await selectWord(page, "один");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(editorOf(page).locator("b")).toHaveText("один");
  expect(await weightOf(page, "один")).toBe("600");
});

test("the editor uses the typeface chosen in canvas settings", async ({ page }) => {
  const family = 'Georgia, "DejaVu Serif", serif';
  await page.addInitScript((value) => {
    window.localStorage.setItem("remo.settings", JSON.stringify({ text: { fontFamily: value } }));
  }, family);
  const { id } = await room(page, "font", { type: "text" });
  await setDelta(page, id, [
    { insert: "Заголовок" },
    { insert: "\n", attributes: { block: "h1" } },
    { insert: TEXT },
  ]);
  await openEditor(page, id);
  const { families, wanted } = await page.evaluate((value) => {
    const familyOf = (element: Element) => getComputedStyle(element).fontFamily;
    // Engines quote the names differently, so the expected stack goes through one too.
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.fontFamily = value;
    return {
      wanted: familyOf(probe),
      families: Array.from(
        document.querySelectorAll(".inline-editor, .inline-editor > div"),
        familyOf,
      ),
    };
  }, family);
  expect(families).toEqual([wanted, wanted, wanted]);
});

for (const type of ["text", "sticky_note", "shape"] as const) {
  test(`${type}: a mark set by somebody else appears in the open editor and survives typing`, async ({
    page,
    browser,
  }) => {
    const { id, slug } = await room(page, `peer-${type}`, { type });
    const { peer, context } = await join(browser, page, slug, id);
    try {
      await openEditor(page, id);
      await selectWord(page, "Один", "after");

      await openEditor(peer, id);
      await selectWord(peer, "два");
      await peer.keyboard.press("ControlOrMeta+b");
      await closeEditor(peer);

      await expect(editorOf(page).locator("b")).toHaveText("два");
      expect(await caretOf(page)).toEqual({ before: "Один", selected: "" });
      await page.keyboard.type(" раз");
      await expect.poll(() => stored(peer, id)).toBe("Один раз |два[b]| три");

      // A selection stays on its words, and the two people's marks add up.
      await selectWord(page, "два");
      await openEditor(peer, id);
      await selectWord(peer, "три");
      await peer.keyboard.press("ControlOrMeta+i");
      await closeEditor(peer);
      await expect(editorOf(page).locator("i")).toHaveText("три");
      expect(await caretOf(page)).toEqual({ before: "Один раз ", selected: "два" });
      await page.keyboard.press("ControlOrMeta+i");
      await closeEditor(page);
      await expect.poll(() => stored(peer, id)).toBe("Один раз |два[bi]| |три[i]|");

      // Undo belongs to the person: it takes back their typing and their italic, never
      // the other one's marks. Typing and a mark are one step or two by the 400 ms pause
      // of the undo history, so the scenario presses until the text is back.
      const pressUntil = async (key: string, wanted: string) => {
        await expect(async () => {
          if ((await stored(page, id)) !== wanted) await page.keyboard.press(key);
          expect(await stored(page, id)).toBe(wanted);
        }).toPass({ intervals: [100], timeout: 5_000 });
        await expect.poll(() => stored(peer, id)).toBe(wanted);
      };
      await pressUntil("ControlOrMeta+z", "Один |два[b]| |три[i]|");
      await pressUntil("ControlOrMeta+Shift+z", "Один раз |два[bi]| |три[i]|");
    } finally {
      await context.close();
    }
  });
}

test("two people typing in one text keep both texts and both carets", async ({ page, browser }) => {
  const { id, slug } = await room(page, "two-carets", { type: "text" });
  const { peer, context } = await join(browser, page, slug, id);
  try {
    await openEditor(page, id);
    await selectWord(page, "Один", "after");
    await openEditor(peer, id);
    await selectWord(peer, "три", "after");
    await Promise.all([
      page.keyboard.type(" AAAAAA", { delay: 40 }),
      peer.keyboard.type(" BBBBBB", { delay: 55 }),
    ]);
    const both = "Один AAAAAA два три BBBBBB";
    await expect.poll(() => stored(page, id)).toBe(both);
    await expect.poll(() => stored(peer, id)).toBe(both);
    await expect(editorOf(page)).toHaveText(both);
    await expect(editorOf(peer)).toHaveText(both);
    expect((await caretOf(page)).before).toBe("Один AAAAAA");
    expect((await caretOf(peer)).before).toBe(both);
  } finally {
    await context.close();
  }
});

test("a mark that arrives during an IME composition waits for it and is kept", async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "the composition is driven through CDP");
  const { id, slug } = await room(page, "ime", { type: "text" });
  const { peer, context } = await join(browser, page, slug, id);
  try {
    await openEditor(page, id);
    await selectWord(page, "три", "after");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });

    await setDelta(peer, id, [
      { insert: "Один " },
      { insert: "два", attributes: { bold: true } },
      { insert: " триに" },
    ]);
    await expect.poll(() => stored(page, id)).toBe("Один |два[b]| триに");
    await expect(editorOf(page).locator("b")).toHaveCount(0);

    await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "日本" });
    await expect.poll(() => stored(page, id)).toBe("Один |два[b]| три日本");
    await expect(editorOf(page).locator("b")).toHaveText("два");
    expect((await caretOf(page)).before).toBe("Один два три日本");
  } finally {
    await context.close();
  }
});

test("a remote mark keeps the empty line the caret is on", async ({ page, browser }) => {
  const { id, slug } = await room(page, "empty-line", { type: "sticky_note", content: "" });
  const { peer, context } = await join(browser, page, slug, id);
  try {
    await openEditor(page, id);
    await page.keyboard.type("# Тема дня");
    await page.keyboard.press("Enter");
    await expect(editorOf(page).locator(":scope > div")).toHaveCount(2);

    await expect.poll(async () => (await object(peer, id)).lines?.[0]?.block).toBe("h1");
    await setDelta(peer, id, [
      { insert: "Тема " },
      { insert: "дня", attributes: { italic: true } },
      { insert: "\n", attributes: { block: "h1" } },
    ]);
    await expect(editorOf(page).locator("i")).toHaveText("дня");
    await expect(editorOf(page).locator(":scope > div")).toHaveCount(2);
    await page.keyboard.type("план");
    await expect.poll(async () =>
      (await object(peer, id)).lines?.map((line) => [line.block ?? null, line.runs.map((run) => run.text).join("|")]),
    ).toEqual([["h1", "Тема |дня"], [null, "план"]]);
  } finally {
    await context.close();
  }
});

test("a remote mark does not lose the words a link is being added to", async ({ page, browser }) => {
  const { id, slug } = await room(page, "link-window", { type: "text" });
  const { peer, context } = await join(browser, page, slug, id);
  try {
    await openEditor(page, id);
    await selectWord(page, "три");
    await page.keyboard.press("ControlOrMeta+k");
    const address = page.locator(".link-window input");
    await expect(address).toBeFocused();
    await setDelta(peer, id, [
      { insert: "Один " },
      { insert: "два", attributes: { bold: true } },
      { insert: " три" },
    ]);
    await expect.poll(() => stored(page, id)).toBe("Один |два[b]| три");
    await address.fill("example.com");
    await page.keyboard.press("Enter");
    await expect.poll(() => stored(peer, id)).toBe("Один |два[b]| |три[a]|");
    await expect(editorOf(page).locator("b")).toHaveText("два");
  } finally {
    await context.close();
  }
});
