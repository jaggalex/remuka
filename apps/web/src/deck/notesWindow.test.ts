import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeDeckNotes,
  formatTimer,
  notesHtml,
  onDeckNotesNavigate,
  openDeckNotes,
  readDeckNotesTokens,
  type DeckNotesPayload,
} from "./notesWindow";

const payload: DeckNotesPayload = {
  room: "Запуск онбординга · обзор",
  lang: "ru",
  title: "Почему команды уходят в первый день",
  index: 2,
  total: 8,
  notes:
    "Начать с вопроса залу: кто начинал работу в новом сервисе с пустого холста?\n\nПоловина новых команд не создаёт вторую комнату.",
  nextTitle: "71 % команд создают вторую команду",
  startedAt: 1_000_000,
  thumb: "data:image/png;base64,iVBORw0KGgo=",
};

afterEach(() => {
  closeDeckNotes();
  vi.unstubAllGlobals();
});

describe("formatTimer (BUILD-BRIEF §13)", () => {
  it("counts from the presentation start, not from the popup open", () => {
    expect(formatTimer(1_000_000, 1_000_000 + 12 * 60_000 + 34_000)).toBe("00:12:34");
    expect(formatTimer(0, 3_723_000)).toBe("01:02:03");
  });

  it("never shows a negative or non-finite clock", () => {
    expect(formatTimer(5_000, 1_000)).toBe("00:00:00");
    expect(formatTimer(Number.NaN, 1_000)).toBe("00:00:00");
    expect(formatTimer(0, Number.POSITIVE_INFINITY)).toBe("00:00:00");
  });
});

describe("notesHtml (BUILD-BRIEF §13)", () => {
  it("writes the RU layout: kicker, title, counter, timer, paragraphs and footer", () => {
    const html = notesHtml(payload);
    expect(html).toContain("<title>Заметки — Запуск онбординга · обзор</title>");
    expect(html).toContain(">Заметки<");
    expect(html).toContain(">Почему команды уходят в первый день<");
    expect(html).toContain(">3 / 8<");
    expect(html).toContain(">00:00:00<");
    expect(html).toContain("<p>Начать с вопроса залу: кто начинал работу в новом сервисе с пустого холста?</p>");
    expect(html).toContain("<p>Половина новых команд не создаёт вторую комнату.</p>");
    expect(html).toContain(">Предыдущий<");
    expect(html).toContain(">Следующий<");
    expect(html).toContain(">Следующий: 71 % команд создают вторую команду<");
    expect(html).toContain("data-started-at=\"1000000\"");
    expect(html).toContain("data-deck-notes=\"1\"");
  });

  it("writes the EN labels when the room is English", () => {
    const html = notesHtml({ ...payload, lang: "en", room: "Onboarding" });
    expect(html).toContain("<title>Notes — Onboarding</title>");
    expect(html).toContain(">Notes<");
    expect(html).toContain(">Previous<");
    expect(html).toContain(">Next<");
    expect(html).toContain(">Next: 71 % команд создают вторую команду<");
    expect(html).not.toContain("Заметки");
  });

  it("escapes script tags in notes and titles instead of executing them", () => {
    const html = notesHtml({
      ...payload,
      title: "<script>alert('title')</script>",
      room: "</title><script>alert('room')</script>",
      notes: "First\n\n<script>alert('notes')</script>",
    });
    expect(html).not.toContain("<script>alert('notes')</script>");
    expect(html).not.toContain("<script>alert('title')</script>");
    expect(html).not.toContain("<script>alert('room')</script>");
    expect(html).toContain("&lt;script&gt;alert(&#39;notes&#39;)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(&#39;title&#39;)&lt;/script&gt;");
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;alert(&#39;room&#39;)&lt;/script&gt;");
  });

  it("does not depend on an inline script; the shipped CSP is script-src 'self'", () => {
    expect(notesHtml(payload)).not.toContain("<script");
  });

  it("shows the empty-notes state and hides the next hint on the last slide", () => {
    const html = notesHtml({
      ...payload,
      notes: "   ",
      index: 7,
      nextTitle: undefined,
    });
    expect(html).toContain(">Нет заметок<");
    expect(html).toContain(">Добавьте заметки в свойствах слайда.<");
    expect(html).toContain('id="next-hint" hidden');
    expect(html).toContain('id="next" disabled');
  });

  it("uses the supplied thumbnail, rejects a non-image thumb and falls back to paper", () => {
    const withThumb = notesHtml(payload);
    expect(withThumb).toContain('src="data:image/png;base64,iVBORw0KGgo="');

    const withoutThumb = notesHtml({ ...payload, thumb: "javascript:alert(1)" });
    expect(withoutThumb).not.toContain("javascript:alert(1)");
    expect(withoutThumb).toContain('id="thumb-img" alt="" decoding="async" hidden');
    expect(withoutThumb).toContain('class="thumb-blank"');
  });

  it("passes the opener's design tokens through as CSS variables", () => {
    const html = notesHtml(payload, {
      "--bg-panel": "rgb(1, 2, 3)",
      "--font-sans": '"Golos Text", system-ui, sans-serif',
      "--type-action-strong": "800 18px/24px var(--font-sans)",
    });
    expect(html).toContain("--bg-panel: rgb(1, 2, 3);");
    expect(html).toContain('--font-sans: "Golos Text", system-ui, sans-serif;');
    expect(html).toContain("--type-action-strong: 800 18px/24px var(--font-sans);");
  });

  it("does not let a token value break out of the style block", () => {
    const html = notesHtml(payload, {
      "--bg-panel": "black; }</style><script>alert(1)</script>",
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("--bg-panel: black");
  });

  it("reads the opener's root tokens through getComputedStyle", () => {
    const tokens = readDeckNotesTokens({
      documentElement: {},
      defaultView: {
        getComputedStyle: () => ({
          getPropertyValue: (name: string) =>
            name === "--bg-panel" ? " rgb(10, 20, 30) " : name === "--font-sans" ? "Golos" : "",
        }),
      },
    } as unknown as Document);
    expect(tokens).toEqual({ "--bg-panel": "rgb(10, 20, 30)", "--font-sans": "Golos" });
  });
});

describe("onDeckNotesNavigate (opener side)", () => {
  const notesSource = {} as MessageEventSource;

  function installWindow(origin = "https://room.test") {
    const handlers = new Set<(event: MessageEvent) => void>();
    vi.stubGlobal("window", {
      location: { origin },
      addEventListener(type: string, handler: (event: MessageEvent) => void) {
        if (type === "message") handlers.add(handler);
      },
      removeEventListener(type: string, handler: (event: MessageEvent) => void) {
        if (type === "message") handlers.delete(handler);
      },
    });
    return {
      handlers,
      dispatch(event: MessageEvent) {
        for (const handler of handlers) handler(event);
      },
    };
  }

  function message(
    source: MessageEventSource,
    data: unknown,
    origin = "https://room.test",
  ): MessageEvent {
    return { source, origin, data } as MessageEvent;
  }

  it("dispatches next and previous from the notes popup", () => {
    const fake = installWindow();
    const listener = vi.fn();
    const unsubscribe = onDeckNotesNavigate(listener);

    fake.dispatch(message(notesSource, { type: "deck-notes:next" }));
    fake.dispatch(message(notesSource, { type: "deck-notes:prev" }));

    expect(listener).toHaveBeenNthCalledWith(1, 1);
    expect(listener).toHaveBeenNthCalledWith(2, -1);

    unsubscribe();
    fake.dispatch(message(notesSource, { type: "deck-notes:next" }));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(fake.handlers.size).toBe(0);
  });

  it("ignores other origins, missing sources and malformed messages", () => {
    const fake = installWindow();
    const listener = vi.fn();
    onDeckNotesNavigate(listener);

    fake.dispatch(message(notesSource, { type: "deck-notes:next" }, "https://evil.test"));
    fake.dispatch(message(null as unknown as MessageEventSource, { type: "deck-notes:next" }));
    fake.dispatch(message(notesSource, null));
    fake.dispatch(message(notesSource, "deck-notes:next"));
    fake.dispatch(message(notesSource, { type: "deck-notes:wat" }));
    fake.dispatch(message(notesSource, { type: "deck-notes:prev", extra: true }));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(-1);
  });
});

describe("openDeckNotes (popup)", () => {
  it("returns false when the browser blocks the popup and asks for the §13 window", () => {
    const open = vi.fn(() => null);
    vi.stubGlobal("window", { open, location: { origin: "https://room.test" } });
    vi.stubGlobal("document", { documentElement: {} });

    expect(openDeckNotes(payload)).toBe(false);
    expect(open).toHaveBeenCalledWith(
      "",
      "remuka-deck-notes",
      "popup,width=900,height=700",
    );
  });


});
