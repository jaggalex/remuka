/**
 * The deterministic deck room for UI acceptance (ADR-337, BUILD-BRIEF §16/§19).
 *
 * The room is built through the same UI and public commands a person uses: the rail
 * toggle, the `+ Slide` gallery, the theme and format controls, `board.deck.notes` and
 * the ordinary text command. Screenshots compare pixels, so the content is fixed prose,
 * not placeholders and not random ids of the day: every run produces the same eight
 * slides in the same order.
 *
 * One owner room is the acceptance room; the theme, format and language variants are
 * separate rooms with the same eight slides, because a room has one theme and one format
 * (ADR-337) and changing them in place would turn the order off-format.
 */
import { expect, type Browser, type Page } from "@playwright/test";
import {
  PASSWORD,
  closeDeckPanel,
  openBoard,
  openDeckPanel,
  seedObject,
  setAccountLanguage,
  type Account,
} from "../../e2e/helpers";

export const DECK_LAYOUT_ORDER = [
  "title",
  "section",
  "title_text",
  "bullets",
  "two_columns",
  "image_text",
  "big_number",
  "quote",
] as const;

export type AcceptanceLayout = (typeof DECK_LAYOUT_ORDER)[number];
export type DeckLocale = "ru" | "en";
export type DeckTheme = "paper" | "graphite";
export type DeckFormat = "16:9" | "4:3";

export interface SlideContent {
  layout: AcceptanceLayout;
  slots: Record<string, string | string[]>;
  notes?: string;
}

const RU: SlideContent[] = [
  {
    layout: "title",
    slots: {
      title: "Запуск онбординга · обзор",
      subtitle: "Как новые команды проходят первые семь дней",
    },
    notes:
      "Открыть встречу вопросом: кто уже запускал онбординг и что запомнилось. Слайд не читать.",
  },
  {
    layout: "section",
    slots: { number: "01", title: "Что мешает старту" },
  },
  {
    layout: "title_text",
    slots: {
      title: "Первая неделя решает, останется ли команда",
      body:
        "Новые клиенты приходят с ожиданием быстрого старта. Если за семь дней команда не видит первого результата, она возвращается к таблицам и ручным процессам — и больше не пробует продукт.",
    },
  },
  {
    layout: "bullets",
    slots: {
      title: "Три шага, которые видит клиент",
      bullets: [
        "Пригласить команду и выбрать роль",
        "Собрать первую комнату из шаблона",
        "Провести короткий разбор итогов",
      ],
    },
    notes:
      "Дать 30 секунд на каждый шаг. Спросить, какой шаг чаще пропускают и почему.",
  },
  {
    layout: "two_columns",
    slots: {
      title: "Было и стало",
      leftHeading: "До",
      left: "Каждый запуск начинается с пустой комнаты и списка вопросов в чате.",
      rightHeading: "После",
      right: "Шаблон комнаты, роли и первый разбор занимают один день.",
    },
  },
  {
    layout: "image_text",
    slots: {
      title: "Карта пути клиента",
      body:
        "Маршрут от приглашения до первого результата: пять точек, где команда может остановиться. Карта обновляется после каждого запуска.",
    },
  },
  {
    layout: "big_number",
    slots: {
      value: "38%",
      label: "команд возвращаются к онбордингу",
      note: "Замер по 24 запускам, сентябрь 2026",
    },
  },
  {
    layout: "quote",
    slots: {
      quote: "«Первые семь дней решают, останется команда или уйдёт»",
      author: "Марина Ковалёва, руководитель внедрения",
    },
  },
];

const EN: SlideContent[] = [
  {
    layout: "title",
    slots: {
      title: "Onboarding launch · overview",
      subtitle: "How new teams spend their first seven days",
    },
    notes:
      "Open with a question: who has launched onboarding before, and what stuck. Do not read the slide.",
  },
  {
    layout: "section",
    slots: { number: "01", title: "What blocks the start" },
  },
  {
    layout: "title_text",
    slots: {
      title: "The first week decides whether a team stays",
      body:
        "New customers arrive expecting a fast start. If the team has no first result within seven days, it returns to spreadsheets and manual work — and never tries the product again.",
    },
  },
  {
    layout: "bullets",
    slots: {
      title: "Three steps the customer sees",
      bullets: [
        "Invite the team and pick a role",
        "Build the first room from a template",
        "Run a short review of the results",
      ],
    },
    notes:
      "Give each step thirty seconds. Ask which step teams skip most often, and why.",
  },
  {
    layout: "two_columns",
    slots: {
      title: "Before and after",
      leftHeading: "Before",
      left: "Every launch starts with an empty room and a list of questions in chat.",
      rightHeading: "After",
      right: "A room template, roles and the first review take one day.",
    },
  },
  {
    layout: "image_text",
    slots: {
      title: "The customer journey map",
      body:
        "The route from invitation to the first result: five points where a team can stop. The map is updated after every launch.",
    },
  },
  {
    layout: "big_number",
    slots: {
      value: "38%",
      label: "of teams return to onboarding",
      note: "Measured across 24 launches, September 2026",
    },
  },
  {
    layout: "quote",
    slots: {
      quote: "“The first seven days decide whether a team stays or leaves”",
      author: "Marina Kovaleva, head of onboarding",
    },
  },
];

export function acceptanceContent(locale: DeckLocale): SlideContent[] {
  return locale === "ru" ? RU : EN;
}

export interface RoomInfo {
  id: string;
  slug: string;
  title: string;
  locale: DeckLocale;
  theme: DeckTheme;
  format: DeckFormat;
}

export interface ViewerInfo {
  email: string;
  userId: string;
}

export interface AcceptanceFixture {
  appOrigin: string;
  account: Account;
  storageState: Awaited<ReturnType<Page["context"]>["storageState"]>;
  viewer: ViewerInfo;
  rooms: {
    base: RoomInfo;
    graphite: RoomInfo;
    fourThree: RoomInfo;
    en: RoomInfo;
    empty: RoomInfo;
    offFormat: RoomInfo;
  };
}

const clean = (value: string) => value.trim();

async function createRoom(
  page: Page,
  orgId: string,
  title: string,
): Promise<{ id: string; slug: string; title: string }> {
  const created = await page.request.post(`/api/orgs/${orgId}/boards`, { data: { title } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const body = (await created.json()) as {
    board: { id: string; slug: string; title?: string };
  };
  return { id: body.board.id, slug: body.board.slug, title: body.board.title ?? title };
}

/** One slide through the real gallery: `+ Slide`, then the layout card at the same index. */
async function addSlide(page: Page, layoutIndex: number): Promise<void> {
  const panel = page.locator(".deck-panel");
  const before = await panel.locator(".deck-list .deck-card").count();
  const add =
    before === 0
      ? panel.locator(".deck-empty").getByRole("button").first()
      : panel.locator(".deck-foot-main").getByRole("button").first();
  await add.click();
  const gallery = page.locator(".deck-gallery");
  await expect(gallery).toBeVisible();
  await gallery.locator(".deck-layout-card").nth(layoutIndex).click();
  await expect(gallery).toHaveCount(0);
  await expect(panel.locator(".deck-list .deck-card")).toHaveCount(before + 1);
}

/** The theme disclosure, opened by a pointer like a person would open it. */
async function chooseTheme(page: Page, theme: DeckTheme): Promise<void> {
  if (theme === "paper") return;
  const panel = page.locator(".deck-panel");
  const summary = panel.locator(".deck-theme details > summary");
  await summary.click();
  // DECK_THEMES order: paper, chalk, mint, peach, graphite, ink.
  const swatch = panel.locator(".deck-swatches [role='radio']").nth(4);
  await expect(swatch).toHaveAttribute("aria-label", /Графит|Graphite/);
  await swatch.click();
  await expect(swatch).toHaveAttribute("aria-checked", "true");
}

/** Format is a deck value; with no slides it writes immediately, with slides it confirms. */
async function chooseFormat(page: Page, format: DeckFormat): Promise<void> {
  if (format === "16:9") return;
  const panel = page.locator(".deck-panel");
  const segments = panel.locator(".deck-controls .rm-segment");
  await expect(segments).toHaveCount(2);
  await segments.nth(1).click();
  const confirm = page.locator(".confirm-dialog");
  if (await confirm.count()) {
    await confirm.getByRole("button", { name: /^(?:Change|Изменить|Сменить)$/ }).click();
  }
  await expect(segments.nth(1)).toHaveClass(/is-selected/);
}

interface BackupBundle {
  widgets: Record<string, { id: string; parentId: string | null; name?: string; type: string }>;
  presentation: string[];
}

async function readBundle(page: Page, boardId: string): Promise<BackupBundle> {
  const response = await page.request.get(`/api/boards/${boardId}/backup?assets=none`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as BackupBundle;
}

async function command(page: Page, boardId: string, command: string, input: unknown): Promise<void> {
  const response = await page.request.post(`/api/boards/${boardId}/commands`, {
    headers: { "Idempotency-Key": `deck-acceptance-${Date.now()}-${Math.random().toString(36).slice(2)}` },
    data: { command, input },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

/** Fixed prose into the slots the gallery created, through the public text command. */
export async function writeContent(
  page: Page,
  boardId: string,
  content: SlideContent[],
): Promise<void> {
  const bundle = await readBundle(page, boardId);
  expect(bundle.presentation).toHaveLength(content.length);
  for (const [index, slide] of content.entries()) {
    const frameId = bundle.presentation[index]!;
    const children = Object.values(bundle.widgets).filter(
      (widget) => widget.parentId === frameId && widget.type === "text",
    );
    for (const [slot, value] of Object.entries(slide.slots)) {
      const widget = children.find((entry) => entry.name === slot);
      expect(widget, `slide ${index + 1} has a "${slot}" text`).toBeTruthy();
      const markdown = Array.isArray(value) ? value.map((item) => `- ${item}`).join("\n") : clean(value);
      await command(page, boardId, "board.item.update", {
        id: widget!.id,
        patch: { markdown },
      });
    }
    if (slide.notes) {
      await command(page, boardId, "board.deck.notes", {
        slideId: frameId,
        text: slide.notes,
      });
    }
  }
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 20_000,
  });
}

async function openRoom(page: Page, slug: string, locale: DeckLocale): Promise<void> {
  // The query is the product's one-off override; the stored choice is the fallback a
  // navigation back into the room reads. Pinning both keeps a variant from inheriting
  // the previous room's interface language.
  await page.addInitScript((value: string) => {
    try {
      window.localStorage.setItem("remo.lang", value);
    } catch {
      /* a private context can refuse storage; the query still carries the language */
    }
  }, locale);
  // The account language wins over the address (ADR-150): set the preference the way
  // the account screen does before the room loads.
  await setAccountLanguage(page, locale);
  await openBoard(page, slug, { lang: locale });
}

async function populateRoom(
  page: Page,
  board: { id: string; slug: string; title: string },
  locale: DeckLocale,
  theme: DeckTheme,
  format: DeckFormat,
  content: SlideContent[],
): Promise<void> {
  await openRoom(page, board.slug, locale);
  await openDeckPanel(page);
  await chooseTheme(page, theme);
  await chooseFormat(page, format);
  for (let index = 0; index < DECK_LAYOUT_ORDER.length; index += 1) {
    await addSlide(page, index);
  }
  await closeDeckPanel(page);
  await writeContent(page, board.id, content);
}

async function makeViewer(
  browser: Browser,
  owner: Page,
  account: Account,
  boardId: string,
): Promise<ViewerInfo> {
  const context = await browser.newContext({ baseURL: new URL(owner.url()).origin });
  try {
    const email = `e2e-deck-viewer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const registered = await context.request.post("/api/auth/register", {
      data: { email, password: PASSWORD, name: "Зритель" },
    });
    expect(registered.ok(), await registered.text()).toBeTruthy();
    const body = (await registered.json()) as { user: { id: string } };
    const invited = await owner.request.post(`/api/orgs/${account.orgId}/invitations`, {
      data: { email },
    });
    expect(invited.ok(), await invited.text()).toBeTruthy();
    const { url } = (await invited.json()) as { url: string };
    const accepted = await context.request.post("/api/invitations/accept", {
      data: { token: new URL(url).searchParams.get("invite") },
    });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const granted = await owner.request.post(`/api/boards/${boardId}/grants`, {
      data: { subjectType: "user", subjectId: body.user.id, role: "viewer" },
    });
    expect(granted.ok(), await granted.text()).toBeTruthy();
    return { email, userId: body.user.id };
  } finally {
    await context.close();
  }
}

/**
 * Build every acceptance room. The page must already be an empty room opened by
 * `freshBoard` with `template: "empty"`; its board becomes the base acceptance room.
 */
export async function buildAcceptanceFixture(
  page: Page,
  browser: Browser,
  account: Account,
): Promise<AcceptanceFixture> {
  const baseBoard = { id: account.boardId, slug: account.slug, title: "Запуск онбординга · обзор" };
  await populateRoom(page, baseBoard, "ru", "paper", "16:9", acceptanceContent("ru"));

  const graphiteBoard = await createRoom(page, account.orgId, "Запуск онбординга · графит");
  await populateRoom(page, graphiteBoard, "ru", "graphite", "16:9", acceptanceContent("ru"));

  const fourThreeBoard = await createRoom(page, account.orgId, "Запуск онбординга · 4:3");
  await populateRoom(page, fourThreeBoard, "ru", "paper", "4:3", acceptanceContent("ru"));

  const enBoard = await createRoom(page, account.orgId, "Onboarding launch · overview");
  await populateRoom(page, enBoard, "en", "paper", "16:9", acceptanceContent("en"));

  const emptyBoard = await createRoom(page, account.orgId, "Пустая колода");
  await openRoom(page, emptyBoard.slug, "ru");

  // Off-format is a separate room: the acceptance room keeps exactly eight slides.
  const offBoard = await createRoom(page, account.orgId, "Кадр не по формату");
  await seedObject(page, offBoard.id, {
    type: "frame",
    x: 0,
    y: 0,
    width: 640,
    height: 480,
    title: "Кадр 640 × 480",
  });
  await openRoom(page, offBoard.slug, "ru");
  await openDeckPanel(page);
  // A frame is a slide from the start (ADR-337 §5): the seeded 640 × 480 frame is
  // already the deck's only, off-format slide.
  await expect(page.locator(".deck-list .deck-card")).toHaveCount(1);
  await closeDeckPanel(page);

  const viewer = await makeViewer(browser, page, account, account.boardId);
  // The base room is the acceptance room; leave the account in its language.
  await setAccountLanguage(page, "ru");
  const storageState = await page.context().storageState();
  const appOrigin = new URL(page.url()).origin;

  const room = (
    board: { id: string; slug: string; title: string },
    locale: DeckLocale,
    theme: DeckTheme,
    format: DeckFormat,
  ): RoomInfo => ({ ...board, locale, theme, format });

  return {
    appOrigin,
    account,
    storageState,
    viewer,
    rooms: {
      base: room(baseBoard, "ru", "paper", "16:9"),
      graphite: room(graphiteBoard, "ru", "graphite", "16:9"),
      fourThree: room(fourThreeBoard, "ru", "paper", "4:3"),
      en: room(enBoard, "en", "paper", "16:9"),
      empty: room(emptyBoard, "ru", "paper", "16:9"),
      offFormat: room(offBoard, "ru", "paper", "16:9"),
    },
  };
}
