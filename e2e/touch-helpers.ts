import { expect, test as base, type Page } from "@playwright/test";
import { openBoard, register } from "./helpers";

/** A test that also fails on an error of the page: a gesture can end right and still throw. */
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    await use(page);
    expect(errors, "errors of the page").toEqual([]);
  },
});

export interface Point {
  x: number;
  y: number;
}
/** One finger: where it lands and where it lifts. */
export interface Finger {
  from: Point;
  to: Point;
}
interface Probe {
  camera: Point & { zoom: number };
  widgets: { id: string; type: string; x: number; y: number; width: number; height: number }[];
  selectedIds: string[];
  probe: (x: number, y: number) => { widget: string | null };
}

export const board = (page: Page) =>
  page.evaluate(() => {
    const { camera, selectedIds, widgets } = (window as unknown as { __remo: Probe }).__remo;
    return {
      camera: { ...camera },
      selectedIds: [...selectedIds],
      widgets: widgets.map(({ id, type, x, y, width, height }) => ({ id, type, x, y, width, height })),
      pageScale: window.visualViewport!.scale,
    };
  });

/** The world point under a point of the screen. */
export const worldAt = (page: Page, point: Point) =>
  page.evaluate(({ x, y }) => {
    const { camera } = (window as unknown as { __remo: Probe }).__remo;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return {
      x: camera.x + (x - rect.left - rect.width / 2) / camera.zoom,
      y: camera.y + (y - rect.top - rect.height / 2) / camera.zoom,
    };
  }, point);

/** Where an object's centre is on the screen. */
export const screenOf = (page: Page, id: string): Promise<Point> =>
  page.evaluate((wanted) => {
    const { camera, widgets } = (window as unknown as { __remo: Probe }).__remo;
    const widget = widgets.find((entry) => entry.id === wanted)!;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (widget.x - camera.x) * camera.zoom,
      y: rect.top + rect.height / 2 + (widget.y - camera.y) * camera.zoom,
    };
  }, id);

/** The centre of a `width`×`height` patch of bare canvas: no object, no panel over it. */
export async function bareCanvas(page: Page, width = 160, height = 60): Promise<Point> {
  const point = await page.evaluate(([w, h]) => {
    const overlay = document.querySelector(".layer.overlay")!;
    const { probe } = (window as unknown as { __remo: Probe }).__remo;
    const free = (x: number, y: number) =>
      document.elementFromPoint(x, y) === overlay && probe(x, y).widget === null;
    for (let y = innerHeight - 20 - h! / 2; y > h! / 2; y -= 10) {
      for (let x = innerWidth - 10 - w! / 2; x > w! / 2; x -= 10) {
        const patch = [-0.5, -0.25, 0, 0.25, 0.5].flatMap((i) =>
          [-0.5, 0, 0.5].map((j) => free(x + i * w!, y + j * h!)));
        if (patch.every(Boolean)) return { x, y };
      }
    }
    return null;
  }, [width, height]);
  if (!point) throw new Error("no bare canvas");
  return point;
}

const STEPS = 10;
const along = (finger: Finger, step: number): Point => ({
  x: finger.from.x + ((finger.to.x - finger.from.x) * step) / STEPS,
  y: finger.from.y + ((finger.to.y - finger.from.y) * step) / STEPS,
});

/**
 * Touch the screen with one or two fingers.
 *
 * Chromium gets real touches through the protocol, so the browser's own page zoom and
 * scrolling take part. WebKit has no such channel: there the pointer events are made by
 * the page, together with the `gesture*` events iOS sends beside them, and the browser's
 * own reaction is not tested. `lead` moves the first finger before the second lands.
 */
export async function touch(page: Page, fingers: Finger[], lead?: Point): Promise<void> {
  const chromium = page.context().browser()!.browserType().name() === "chromium";
  const first = lead ? { ...fingers[0]!, from: lead } : fingers[0]!;
  const start = fingers[0]!.from;
  const moving = [first, ...fingers.slice(1)];
  if (!chromium) {
    await page.evaluate(async ({ start, lead, moving, steps }) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const targets = new Map<number, Element>();
      const send = (type: string, id: number, at: Point) => {
        if (type === "pointerdown") targets.set(id, document.elementFromPoint(at.x, at.y)!);
        targets.get(id)!.dispatchEvent(new PointerEvent(type, {
          pointerId: 100 + id, pointerType: "touch", isPrimary: id === 0, bubbles: true, cancelable: true,
          composed: true, clientX: at.x, clientY: at.y, button: type === "pointermove" ? -1 : 0,
          buttons: type === "pointerup" ? 0 : 1,
        }));
      };
      const gesture = (type: string, scale: number, at: Point) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, { scale: { value: scale }, clientX: { value: at.x }, clientY: { value: at.y } });
        targets.get(0)!.dispatchEvent(event);
      };
      const at = (finger: { from: Point; to: Point }, step: number) => ({
        x: finger.from.x + ((finger.to.x - finger.from.x) * step) / steps,
        y: finger.from.y + ((finger.to.y - finger.from.y) * step) / steps,
      });
      const span = (step: number) => Math.hypot(
        at(moving[0]!, step).x - at(moving[1]!, step).x, at(moving[0]!, step).y - at(moving[1]!, step).y);
      send("pointerdown", 0, start);
      if (lead) for (let step = 1; step <= steps; step += 1) {
        send("pointermove", 0, at({ from: start, to: lead }, step));
        await frame();
      }
      if (moving[1]) {
        send("pointerdown", 1, moving[1].from);
        gesture("gesturestart", 1, moving[1].from);
      }
      for (let step = 1; step <= steps; step += 1) {
        moving.forEach((finger, id) => send("pointermove", id, at(finger, step)));
        if (moving[1]) gesture("gesturechange", span(step) / span(0), moving[1].from);
        await frame();
      }
      moving.forEach((finger, id) => send("pointerup", id, finger.to));
      if (moving[1]) gesture("gestureend", span(steps) / span(0), moving[1].from);
    }, { start, lead, moving, steps: STEPS });
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: Point[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
  await send("touchStart", [start]);
  if (lead) for (let step = 1; step <= STEPS; step += 1) {
    await send("touchMove", [along({ from: start, to: lead }, step)]);
  }
  if (fingers[1]) await send("touchStart", moving.map((finger) => finger.from));
  for (let step = 1; step <= STEPS; step += 1) {
    await send("touchMove", moving.map((finger) => along(finger, step)));
    await page.waitForTimeout(8);
  }
  // A finger that lifts on the move is a fling, and Chromium drops a tap that follows it at
  // once, on an empty page too. So the finger comes to rest first.
  await page.waitForTimeout(80);
  await send("touchEnd", []);
  await cdp.detach();
}

/** Two fingers moving apart (or together) on a horizontal line through `centre`. */
export const pinch = (centre: Point, from: number, to: number): Finger[] => [
  { from: { x: centre.x - from / 2, y: centre.y }, to: { x: centre.x - to / 2, y: centre.y } },
  { from: { x: centre.x + from / 2, y: centre.y }, to: { x: centre.x + to / 2, y: centre.y } },
];

/** This zoom, with the object left where it is on the screen. */
export async function zoomTo(page: Page, id: string, zoom: number) {
  const at = await screenOf(page, id);
  const { camera } = await board(page);
  await page.evaluate(({ at, ratio }) => {
    const canvas = document.elementFromPoint(at.x, at.y)!;
    // The wheel takes at most a quarter at a time.
    const steps = Math.ceil(Math.abs(Math.log(ratio)) / 0.2);
    for (let step = 0; step < steps; step += 1) {
      canvas.dispatchEvent(new WheelEvent("wheel", {
        ctrlKey: true, deltaY: -Math.log(ratio) / steps / 0.005, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true,
      }));
    }
  }, { at, ratio: zoom / camera.zoom });
  await expect.poll(async () => (await board(page)).camera.zoom).toBeCloseTo(zoom, 2);
}

/**
 * One finger that lands, stays for `ms` and lifts where it was. In WebKit the events are made
 * by the page, as in `touch`; Chromium sends its own `contextmenu` for a real long touch.
 */
export async function hold(page: Page, at: Point, ms = 900): Promise<void> {
  if (page.context().browser()!.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...at, id: 0 }] });
    await page.waitForTimeout(ms);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
    return;
  }
  await page.evaluate(async ({ at, ms }) => {
    const target = document.elementFromPoint(at.x, at.y)!;
    const send = (type: string) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 100, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, composed: true,
      clientX: at.x, clientY: at.y, button: 0, buttons: type === "pointerup" ? 0 : 1,
    }));
    send("pointerdown");
    await new Promise((resolve) => setTimeout(resolve, ms));
    send("pointerup");
  }, { at, ms });
}

/** Rows of the open menus that a finger cannot reach, scrolling the menu included. */
export async function rowsOutOfReach(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const menu of document.querySelectorAll<HTMLElement>(".context-menu, .rm-menu")) {
      const outer = menu.getBoundingClientRect();
      if (outer.left < 0 || outer.top < 0 || outer.right > innerWidth || outer.bottom > innerHeight) bad.push("the menu is off the screen");
      const scrolled = menu.scrollTop;
      for (const row of menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')) {
        row.scrollIntoView({ block: "nearest" });
        const box = row.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!hit || !row.contains(hit)) bad.push(row.textContent || row.getAttribute("aria-label") || "?");
      }
      menu.scrollTop = scrolled;
    }
    return bad;
  });
}

/** The longest a case and one action in it may take. */
const CASE_MS = 45_000;
const ACTION_MS = 15_000;

const KEY = () => ({ "Idempotency-Key": `case-${Date.now()}-${Math.random()}` });
const commanded = (page: Page, boardId: string, command: string, input: Record<string, unknown>) =>
  page.request.post(`/api/boards/${boardId}/commands`, { headers: KEY(), data: { command, input } });

/** The room as it was before the first case: no menu, no panel, no selection, no object. */
async function emptied(page: Page, boardId: string) {
  const open = page.locator(".context-menu, .rm-menu, .inline-editor");
  for (let step = 0; step < 4 && (await open.count()); step += 1) await page.keyboard.press("Escape");
  await expect(open).toHaveCount(0);
  const panel = page.locator("aside.inspector");
  if (await panel.isVisible()) {
    await panel.locator(".inspector-head button").last().tap();
    await expect(panel).toBeHidden();
  }
  await expect.poll(async () => {
    const { widgets } = await board(page);
    for (const { id } of widgets) {
      if ((await commanded(page, boardId, "board.item.delete", { id })).ok()) continue;
      // A locked one, or one that went with its container.
      await commanded(page, boardId, "board.item.update", { id, patch: { locked: false } });
      await commanded(page, boardId, "board.item.delete", { id });
    }
    return (await board(page)).widgets.length;
  }, { intervals: [50, 100, 200] }).toBe(0);
  await expect.poll(async () => (await board(page)).selectedIds).toEqual([]);
}

/**
 * Cases that differ in one word, in one room: opening a room costs more than most of them.
 *
 * Every case is a step with its own name, and starts with an empty room; another language
 * gets another account. A failed one is noted
 * with its screenshot, the next gets a new room, and the test fails at the end with all of
 * them, so one failure never hides another.
 */
export async function eachCase<T>(
  page: Page,
  room: { tag: string; lang?: (one: T) => "ru" | "en" },
  cases: readonly T[],
  name: (one: T) => string,
  run: (one: T, boardId: string) => Promise<void>,
): Promise<void> {
  const info = base.info();
  info.setTimeout(CASE_MS * (cases.length + 1));
  // Without a limit of its own, one missing button would take the time of all the cases.
  page.setDefaultTimeout(ACTION_MS);
  let owner = "";
  const errors: string[] = [];
  const listen = (error: Error) => errors.push(error.message);
  page.on("pageerror", listen);
  const failed: string[] = [];
  let boardId = "";
  let spoken = "";
  for (const one of cases) {
    errors.length = 0;
    const lang = room.lang?.(one) ?? "ru";
    if (lang !== spoken) owner = boardId = "";
    spoken = lang;
    try {
      await base.step(name(one), async () => {
        const reused = boardId && (await emptied(page, boardId).then(() => true, () => false));
        // The account keeps the language of its first page.
        owner ||= (await register(page, room.tag)).orgId;
        if (!reused) {
          const made = await page.request.post(`/api/orgs/${owner}/boards`, { data: { title: room.tag } });
          expect(made.ok(), await made.text()).toBeTruthy();
          const { board: next } = (await made.json()) as { board: { id: string; slug: string } };
          await openBoard(page, next.slug, { lang, template: "empty" });
          boardId = next.id;
        }
        await run(one, boardId);
        expect(errors, "errors of the page").toEqual([]);
      }, { timeout: CASE_MS });
    } catch (error) {
      boardId = "";
      failed.push(`— ${name(one)}: ${(error as Error).message}`);
      await info.attach(`${name(one)}.png`, { body: await page.screenshot(), contentType: "image/png" }).catch(() => {});
    }
  }
  page.off("pageerror", listen);
  if (failed.length) throw new Error(`${failed.length} of ${cases.length} cases failed\n\n${failed.join("\n\n")}`);
}

/** The camera and the layers stand where they stood 60 ms ago. */
export async function rested(page: Page) {
  let before = "";
  await expect.poll(async () => {
    const now = await page.evaluate(() => {
      const { camera } = (window as unknown as { __remo: Probe }).__remo;
      const layers = document.querySelectorAll(".layer.overlay, .tool-rail-panel, .canvas-hud, .sticky-bar, .sticker-sheet, .context-menu, aside.inspector");
      return JSON.stringify([camera, ...[...layers].map((layer) => layer.getBoundingClientRect())]);
    });
    const same = now === before;
    before = now;
    return same;
  }, { intervals: [60] }).toBe(true);
}
