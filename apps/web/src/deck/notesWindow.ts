/**
 * The presenter's notes window (ADR-337, BUILD-BRIEF §13).
 *
 * This is a separate browser window, not a React route: the presenter keeps the room
 * on screen and the notes on another display. A popup opened with `window.open` is its
 * own browsing context, so a tab/window share does not capture it; full-screen sharing
 * is outside this module's promise.
 *
 * The document is written once with inline CSS. Its behaviour is attached from the
 * opener: the shipped CSP is `script-src 'self'` (no `'unsafe-inline'`), and Chromium
 * blocks inline scripts in this `about:blank` popup. That keeps the window dependency
 * free — no React app and no second route — while still following the app theme.
 *
 * The opener and the popup talk over `postMessage`; every piece of user data is written
 * with `textContent` or escaped into the initial document.
 *
 * Import-safe on the server: every DOM access happens inside a function call.
 */

/** The named window: reopening focuses and updates the same presenter notes. */
const NOTES_WINDOW_NAME = "remuka-deck-notes";
const NOTES_WINDOW_FEATURES = "popup,width=900,height=700";

/** The popup renders user data as text; a thumbnail must be a raster data URL. */
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i;

export type DeckNotesLang = "ru" | "en";

export interface DeckNotesPayload {
  room: string;
  lang: DeckNotesLang;
  title: string;
  index: number;
  total: number;
  notes: string;
  nextTitle?: string;
  startedAt: number;
  thumb?: string;
}

type NotesCopy = {
  kicker: string;
  previous: string;
  next: string;
  nextPrefix: string;
  emptyTitle: string;
  emptyBody: string;
  timerLabel: string;
  windowTitle: (room: string) => string;
};

/**
 * The popup is a separate document and has no React i18n provider, so it carries the
 * two label sets it needs. The values mirror the deck strings; user data never becomes
 * markup.
 */
const NOTES_COPY: Record<DeckNotesLang, NotesCopy> = {
  ru: {
    kicker: "Заметки",
    previous: "Предыдущий",
    next: "Следующий",
    nextPrefix: "Следующий:",
    emptyTitle: "Нет заметок",
    emptyBody: "Добавьте заметки в свойствах слайда.",
    timerLabel: "Время показа",
    windowTitle: (room) => `Заметки — ${room}`,
  },
  en: {
    kicker: "Notes",
    previous: "Previous",
    next: "Next",
    nextPrefix: "Next:",
    emptyTitle: "No notes",
    emptyBody: "Add notes in the slide properties.",
    timerLabel: "Elapsed time",
    windowTitle: (room) => `Notes — ${room}`,
  },
};

/**
 * The tokens the popup needs. The values are the opener's computed values, never a
 * hard-coded product colour: a missing token falls through to a CSS system colour.
 */
const TOKEN_NAMES = [
  "--bg-panel",
  "--bg-raised",
  "--bg-hover",
  "--bg-active",
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--border-subtle",
  "--border-strong",
  "--border-ink",
  "--border-focus",
  "--accent-cta",
  "--accent-cta-hover",
  "--text-on-cta",
  "--shadow-card",
  "--font-sans",
  "--type-action-strong",
  "--type-caption",
  "--type-label",
  "--type-reading",
  "--radius-xs",
  "--radius-control",
  "--panel-border-width",
] as const;

type DeckNotesTokenName = (typeof TOKEN_NAMES)[number];

export type DeckNotesTokens = Partial<Record<DeckNotesTokenName, string>>;

/** Read the theme from the opener's root element. A missing token is simply absent. */
export function readDeckNotesTokens(doc: Document): DeckNotesTokens {
  const view = doc.defaultView;
  if (!view) return {};
  let computed: CSSStyleDeclaration;
  try {
    computed = view.getComputedStyle(doc.documentElement);
  } catch {
    return {};
  }
  const tokens: DeckNotesTokens = {};
  for (const name of TOKEN_NAMES) {
    const value = computed.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  return tokens;
}

/** The timer is a presentation clock, not a timestamp: `00:12:34`, from `startedAt`. */
export function formatTimer(startedAt: number, now: number): string {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return "00:00:00";
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  const seconds = elapsed % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}

function safeCount(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : fallback;
}

function safeText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function safeThumb(value: unknown): string | undefined {
  return typeof value === "string" && DATA_IMAGE.test(value) ? value : undefined;
}

function tokenVariables(tokens: DeckNotesTokens): string {
  const lines: string[] = [];
  let hasFont = false;
  for (const [name, value] of Object.entries(tokens)) {
    if (!TOKEN_NAMES.includes(name as DeckNotesTokenName)) continue;
    if (typeof value !== "string" || !value.trim()) continue;
    // A token comes from the app's own stylesheets, but keep it from leaving the
    // declaration block if a caller passes an unexpected value.
    if (/[;{}<>]/.test(value)) continue;
    if (name === "--font-sans") hasFont = true;
    lines.push(`${name}: ${value.trim()};`);
  }
  // Copied --type-* values refer to --font-sans. Keep the shorthand valid even if the
  // opener has no font token at all; this is a fallback, not a replacement.
  if (!hasFont) {
    lines.push('--font-sans: system-ui, -apple-system, "Segoe UI", sans-serif;');
  }
  return lines.join("\n");
}

function paragraphMarkup(notes: string): string {
  return notes
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ""))
    .filter((block) => block.length > 0)
    .map((block) => `<p>${escapeHtml(block)}</p>`)
    .join("");
}

function notesMarkup(notes: string, copy: NotesCopy): string {
  if (!notes.trim()) {
    return `<div class="empty"><div class="empty-title">${escapeHtml(
      copy.emptyTitle,
    )}</div><div class="empty-body">${escapeHtml(copy.emptyBody)}</div></div>`;
  }
  return paragraphMarkup(notes);
}

const TIMER_ICON = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.5V8l2.5 1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const PREV_ICON = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const NEXT_ICON = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * The complete popup document. Pure and testable: no DOM access. The second argument
 * is the opener's computed token map; without it the CSS falls back to system colours.
 */
export function notesHtml(payload: DeckNotesPayload, tokens: DeckNotesTokens = {}): string {
  const lang: DeckNotesLang = payload.lang === "en" ? "en" : "ru";
  const copy = NOTES_COPY[lang];
  const room = safeText(payload.room);
  const title = safeText(payload.title);
  const notes = safeText(payload.notes);
  const nextTitle = safeText(payload.nextTitle);
  const nextTitleText = nextTitle.trim() ? nextTitle : "";
  const startedAt = safeCount(payload.startedAt);
  const index = safeCount(payload.index);
  const total = safeCount(payload.total);
  const position = total > 0 ? Math.min(index + 1, total) : 0;
  const prevDisabled = index <= 0;
  const nextDisabled = total <= 0 || index >= total - 1;
  const thumb = safeThumb(payload.thumb);
  const thumbMarkup = thumb
    ? `<img id="thumb-img" alt="" decoding="async" src="${escapeHtml(thumb)}">`
    : `<img id="thumb-img" alt="" decoding="async" hidden>`;
  const blankMarkup = `<div id="thumb-blank" class="thumb-blank"${thumb ? " hidden" : ""}></div>`;
  const nextHint = nextTitleText ? escapeHtml(`${copy.nextPrefix} ${nextTitleText}`) : "";
  const nextHintHidden = nextTitleText ? "" : " hidden";

  return `<!doctype html>
<html lang="${lang}" data-deck-notes="1" data-started-at="${startedAt}" data-index="${index}" data-total="${total}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(copy.windowTitle(room))}</title>
<style>
:root {
${tokenVariables(tokens)}
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; }
body { min-width: 640px; min-height: 480px; background: var(--bg-panel, Canvas); color: var(--text-primary, CanvasText); font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif); -webkit-font-smoothing: antialiased; scrollbar-color: var(--border-strong, ButtonBorder) var(--bg-panel, Canvas); scrollbar-width: thin; }
.notes-window { display: flex; flex-direction: column; height: 100%; min-height: 480px; background: var(--bg-panel, Canvas); }
.head { flex: 0 0 auto; display: flex; align-items: center; gap: 16px; padding: 20px 32px 16px; border-bottom: 1px solid var(--border-subtle, ButtonBorder); }
.thumb { flex: 0 0 128px; width: 128px; height: 72px; overflow: hidden; border: 1px solid var(--border-subtle, ButtonBorder); border-radius: var(--radius-xs, 2px); background: var(--bg-raised, Canvas); }
.thumb img { display: block; width: 100%; height: 100%; object-fit: contain; }
.thumb-blank { width: 100%; height: 100%; background: var(--bg-raised, Canvas); }
.titles { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kicker { font: var(--type-caption, 400 12px/16px var(--font-sans, system-ui, sans-serif)); color: var(--text-muted, GrayText); }
.slide-title { margin: 0; font: var(--type-action-strong, 800 18px/24px var(--font-sans, system-ui, sans-serif)); color: var(--text-primary, CanvasText); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.meta { flex: 0 0 auto; min-width: 77px; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
.counter { font: var(--type-action-strong, 800 18px/24px var(--font-sans, system-ui, sans-serif)); color: var(--text-primary, CanvasText); font-variant-numeric: tabular-nums; white-space: nowrap; }
.timer { display: flex; align-items: center; gap: 6px; color: var(--text-muted, GrayText); font: var(--type-caption, 400 12px/16px var(--font-sans, system-ui, sans-serif)); }
.timer svg { width: 16px; height: 16px; flex: 0 0 16px; }
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.notes-body { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 24px 32px; scrollbar-gutter: stable; }
.notes { flex: 1 0 auto; display: flex; flex-direction: column; margin: 0; font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif); font-size: 20px; line-height: 30px; color: var(--text-primary, CanvasText); overflow-wrap: anywhere; }
.notes p { margin: 0 0 30px; white-space: pre-wrap; }
.notes p:last-child { margin-bottom: 0; }
.empty { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; }
.empty-title { font: var(--type-action-strong, 800 18px/24px var(--font-sans, system-ui, sans-serif)); color: var(--text-primary, CanvasText); }
.empty-body { font: var(--type-reading, 400 16px/24px var(--font-sans, system-ui, sans-serif)); color: var(--text-muted, GrayText); }
.foot { flex: 0 0 65px; height: 65px; display: flex; align-items: center; gap: 12px; padding: 16px 32px; border-top: 1px solid var(--border-subtle, ButtonBorder); }
.btn { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 32px; padding: 0 14px; border-radius: var(--radius-control, 12px); border: var(--panel-border-width, 1.5px) solid transparent; font: var(--type-label, 600 13px/18px var(--font-sans, system-ui, sans-serif)); cursor: pointer; white-space: nowrap; background: transparent; color: var(--text-primary, CanvasText); }
.btn svg { width: 16px; height: 16px; flex: 0 0 16px; }
.btn-secondary { background: var(--bg-panel, Canvas); color: var(--text-primary, CanvasText); border-color: var(--border-ink, ButtonBorder); }
.btn-secondary:hover:not(:disabled) { background: var(--bg-hover, ButtonFace); }
.btn-primary { background: var(--accent-cta, CanvasText); color: var(--text-on-cta, Canvas); border-color: var(--border-ink, ButtonBorder); box-shadow: var(--shadow-card, none); font-weight: 700; }
.btn-primary:hover:not(:disabled) { background: var(--accent-cta-hover, CanvasText); }
.btn:focus-visible { outline: 2px solid var(--border-focus, Highlight); outline-offset: 2px; }
.btn:disabled { background: var(--bg-hover, ButtonFace); color: var(--text-muted, GrayText); border-color: transparent; box-shadow: none; cursor: default; }
.next-hint { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; font: var(--type-label, 600 13px/18px var(--font-sans, system-ui, sans-serif)); color: var(--text-muted, GrayText); }
</style>
</head>
<body>
<div class="notes-window">
  <header class="head">
    <div class="thumb" aria-hidden="true">${thumbMarkup}${blankMarkup}</div>
    <div class="titles">
      <div class="kicker">${escapeHtml(copy.kicker)}</div>
      <h1 class="slide-title" id="slide-title">${escapeHtml(title)}</h1>
    </div>
    <div class="meta">
      <div class="counter" id="counter">${position} / ${total}</div>
      <div class="timer" role="timer"><span class="sr-only">${escapeHtml(copy.timerLabel)}</span>${TIMER_ICON}<span id="timer">00:00:00</span></div>
    </div>
  </header>
  <main class="notes-body" id="notes-body">
    <div class="notes" id="notes">${notesMarkup(notes, copy)}</div>
  </main>
  <footer class="foot" style="flex:0 0 65px;height:65px;min-height:65px">
    <button type="button" class="btn btn-secondary" id="prev"${prevDisabled ? " disabled" : ""}>${PREV_ICON}<span>${escapeHtml(copy.previous)}</span></button>
    <div class="next-hint" id="next-hint"${nextHintHidden}>${nextHint}</div>
    <button type="button" class="btn btn-primary" id="next"${nextDisabled ? " disabled" : ""}><span>${escapeHtml(copy.next)}</span>${NEXT_ICON}</button>
  </footer>
</div>
</body>
</html>`;
}



type DeckNotesElements = {
  doc: Document;
  title: HTMLElement;
  counter: HTMLElement;
  timer: HTMLElement;
  notes: HTMLElement;
  notesBody: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  nextHint: HTMLElement;
  thumbImg: HTMLImageElement;
  thumbBlank: HTMLElement;
};

type DeckNotesController = {
  apply(payload: DeckNotesPayload): void;
  close(): void;
  cleanup(): void;
};

/** One controller per popup; a WeakMap keeps a closed window collectable. */
const controllers = new WeakMap<Window, DeckNotesController>();

/** The live popup. `null` means this module instance has not opened one. */
let notesWindow: Window | null = null;

function getDeckNotesElements(popup: Window): DeckNotesElements | null {
  try {
    const doc = popup.document;
    const title = doc.getElementById("slide-title");
    const counter = doc.getElementById("counter");
    const timer = doc.getElementById("timer");
    const notes = doc.getElementById("notes");
    const notesBody = doc.getElementById("notes-body");
    const prev = doc.getElementById("prev");
    const next = doc.getElementById("next");
    const nextHint = doc.getElementById("next-hint");
    const thumbImg = doc.getElementById("thumb-img");
    const thumbBlank = doc.getElementById("thumb-blank");
    if (!title || !counter || !timer || !notes || !notesBody || !prev || !next || !nextHint || !thumbImg || !thumbBlank) {
      return null;
    }
    return {
      doc,
      title,
      counter,
      timer,
      notes,
      notesBody,
      prev: prev as HTMLButtonElement,
      next: next as HTMLButtonElement,
      nextHint,
      thumbImg: thumbImg as HTMLImageElement,
      thumbBlank,
    };
  } catch {
    return null;
  }
}

/**
 * Wire the popup's DOM and message channel from the opener. The shipped CSP is
 * `script-src 'self'` without `'unsafe-inline'`; an inline script in this `about:blank`
 * popup is blocked, so the behaviour lives here and the document stays HTML/CSS.
 */
function attachDeckNotes(popup: Window, payload: DeckNotesPayload): DeckNotesController | null {
  const els = getDeckNotesElements(popup);
  if (!els) return null;
  const view: DeckNotesElements = els;

  const lang: DeckNotesLang = payload.lang === "en" ? "en" : "ru";
  const copy = NOTES_COPY[lang];
  let room = safeText(payload.room);
  let startedAt = safeCount(payload.startedAt);
  let index = safeCount(payload.index);
  let total = safeCount(payload.total);
  let currentNotes: string | null = null;
  let timerId: number | null = null;

  function stopTimer(): void {
    if (timerId !== null) {
      try {
        popup.clearInterval(timerId);
      } catch {
        // The popup window is already gone.
      }
      timerId = null;
    }
  }

  function tick(): void {
    if (popup.closed) {
      stopTimer();
      return;
    }
    view.timer.textContent = startedAt > 0 ? formatTimer(startedAt, Date.now()) : "00:00:00";
  }

  function startTimer(): void {
    tick();
    if (timerId === null) timerId = popup.setInterval(tick, 1000);
  }

  function renderNotes(value: string): void {
    currentNotes = value;
    view.notes.textContent = "";
    if (!value.trim()) {
      const empty = view.doc.createElement("div");
      empty.className = "empty";
      const emptyTitle = view.doc.createElement("div");
      emptyTitle.className = "empty-title";
      emptyTitle.textContent = copy.emptyTitle;
      const emptyBody = view.doc.createElement("div");
      emptyBody.className = "empty-body";
      emptyBody.textContent = copy.emptyBody;
      empty.appendChild(emptyTitle);
      empty.appendChild(emptyBody);
      view.notes.appendChild(empty);
    } else {
      const blocks = value.replace(/\r\n?/g, "\n").split(/\n{2,}/);
      for (const block of blocks) {
        const text = block.replace(/^\n+|\n+$/g, "");
        if (!text) continue;
        const paragraph = view.doc.createElement("p");
        paragraph.textContent = text;
        view.notes.appendChild(paragraph);
      }
    }
    view.notesBody.scrollTop = 0;
  }

  function setPosition(nextIndex: unknown, nextTotal: unknown): void {
    index = safeCount(nextIndex, index);
    total = safeCount(nextTotal, total);
    const shown = total > 0 ? Math.min(index + 1, total) : 0;
    view.counter.textContent = `${shown} / ${total}`;
    view.prev.disabled = index <= 0;
    view.next.disabled = total <= 0 || index >= total - 1;
  }

  function setNextTitle(value: unknown): void {
    const title = safeText(value);
    if (title.trim()) {
      view.nextHint.textContent = `${copy.nextPrefix} ${title}`;
      view.nextHint.hidden = false;
    } else {
      view.nextHint.textContent = "";
      view.nextHint.hidden = true;
    }
  }

  function setThumb(value: unknown): void {
    const thumb = safeThumb(value);
    if (thumb) {
      view.thumbImg.src = thumb;
      view.thumbImg.hidden = false;
      view.thumbBlank.hidden = true;
    } else {
      view.thumbImg.removeAttribute("src");
      view.thumbImg.hidden = true;
      view.thumbBlank.hidden = false;
    }
  }

  function apply(next: DeckNotesPayload): void {
    if (!next || typeof next !== "object") return;
    if (typeof next.room === "string") {
      room = next.room;
      view.doc.title = copy.windowTitle(room);
    }
    if (typeof next.title === "string") view.title.textContent = next.title;
    if (typeof next.notes === "string" && next.notes !== currentNotes) {
      renderNotes(next.notes);
    }
    setNextTitle(next.nextTitle);
    setPosition(next.index, next.total);
    if (typeof next.startedAt === "number" && Number.isFinite(next.startedAt) && next.startedAt > 0) {
      startedAt = Math.trunc(next.startedAt);
      tick();
    }
    setThumb(next.thumb);
  }

  function post(type: "deck-notes:prev" | "deck-notes:next"): void {
    try {
      popup.opener?.postMessage({ type }, targetOrigin());
    } catch {
      // The opener may already be gone; the popup is still closable by the browser.
    }
  }

  function onPrev(): void {
    post("deck-notes:prev");
  }

  function onNext(): void {
    post("deck-notes:next");
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      post("deck-notes:prev");
    } else if (event.key === "ArrowRight" || event.key === "PageDown") {
      event.preventDefault();
      post("deck-notes:next");
    }
  }

  function onThumbError(): void {
    view.thumbImg.hidden = true;
    view.thumbBlank.hidden = false;
  }

  function onPageHide(): void {
    stopTimer();
  }

  function onPageShow(): void {
    startTimer();
  }

  function cleanup(): void {
    stopTimer();
    view.prev.removeEventListener("click", onPrev);
    view.next.removeEventListener("click", onNext);
    view.doc.removeEventListener("keydown", onKeyDown);
    view.thumbImg.removeEventListener("error", onThumbError);
    try {
      popup.removeEventListener("message", onMessage);
      popup.removeEventListener("pagehide", onPageHide);
      popup.removeEventListener("beforeunload", onPageHide);
      popup.removeEventListener("pageshow", onPageShow);
    } catch {
      // The window is already gone; there is nothing left to unbind.
    }
    controllers.delete(popup);
  }

  function close(): void {
    stopTimer();
    cleanup();
    try {
      if (!popup.closed) popup.close();
    } catch {
      // Nothing else to do: the popup is already closed.
    }
  }

  function onMessage(event: MessageEvent): void {
    // This listener is attached to the popup window; `window` here is the opener,
    // which is the popup's `window.opener`.
    if (event.source !== window) return;
    const data: unknown = event.data;
    if (!data || typeof data !== "object") return;
    const type = (data as { type?: unknown }).type;
    if (type === "deck-notes:update") {
      apply((data as { payload: DeckNotesPayload }).payload);
    } else if (type === "deck-notes:close") {
      close();
    }
  }

  view.prev.addEventListener("click", onPrev);
  view.next.addEventListener("click", onNext);
  view.doc.addEventListener("keydown", onKeyDown);
  view.thumbImg.addEventListener("error", onThumbError);
  popup.addEventListener("message", onMessage);
  popup.addEventListener("pagehide", onPageHide);
  popup.addEventListener("beforeunload", onPageHide);
  popup.addEventListener("pageshow", onPageShow);

  setPosition(index, total);
  startTimer();

  const controller: DeckNotesController = { apply, close, cleanup };
  controllers.set(popup, controller);
  return controller;
}

function isNotesPopupDocument(popup: Window): boolean {
  try {
    return popup.document.documentElement.getAttribute("data-deck-notes") === "1";
  } catch {
    return false;
  }
}

function writeNotesDocument(popup: Window, html: string): boolean {
  try {
    const doc = popup.document;
    doc.open();
    doc.write(html);
    doc.close();
    return true;
  } catch {
    return false;
  }
}

function targetOrigin(): string {
  try {
    const origin = window.location.origin;
    return origin && origin !== "null" ? origin : "*";
  } catch {
    return "*";
  }
}

function postToWindow(popup: Window, message: unknown): boolean {
  try {
    popup.postMessage(message, targetOrigin());
    return true;
  } catch {
    return false;
  }
}

/**
 * Open or focus the presenter notes. Returns `false` when the browser blocks the popup.
 * A second call with the same name reuses the window and applies the new slide to the
 * existing controller, so the timer and scroll position belong to one live window.
 */
export function openDeckNotes(payload: DeckNotesPayload): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;

  if (notesWindow) {
    try {
      if (notesWindow.closed) notesWindow = null;
    } catch {
      notesWindow = null;
    }
  }

  let popup: Window | null = null;
  try {
    popup = window.open("", NOTES_WINDOW_NAME, NOTES_WINDOW_FEATURES);
  } catch {
    return false;
  }
  if (!popup) return false;
  if (popup === window) return false;

  let ok = false;
  try {
    const controller = controllers.get(popup);
    if (isNotesPopupDocument(popup) && controller) {
      controller.apply(payload);
      ok = true;
    } else {
      ok = writeNotesDocument(popup, notesHtml(payload, readDeckNotesTokens(document)));
      if (ok) ok = attachDeckNotes(popup, payload) !== null;
    }
  } catch {
    ok = false;
  }

  if (!ok) {
    notesWindow = null;
    try {
      popup.close();
    } catch {
      // Nothing else to do: the caller shows the blocked-popup message.
    }
    return false;
  }

  notesWindow = popup;
  try {
    popup.focus();
  } catch {
    // A popup that cannot be focused is still open; the show must not fail.
  }
  return true;
}

/** Follow the presentation. No-op when the window is closed or was never opened. */
export function updateDeckNotes(payload: DeckNotesPayload): void {
  const popup = notesWindow;
  if (!popup) return;
  try {
    if (popup.closed) {
      notesWindow = null;
      return;
    }
  } catch {
    notesWindow = null;
    return;
  }
  const controller = controllers.get(popup);
  if (!controller) return;
  if (!postToWindow(popup, { type: "deck-notes:update", payload })) {
    controller.apply(payload);
  }
}

/** Ask the popup to stop its timer and close; a direct close is the fallback. */
export function closeDeckNotes(): void {
  const popup = notesWindow;
  notesWindow = null;
  if (!popup) return;
  const controller = controllers.get(popup);
  postToWindow(popup, { type: "deck-notes:close" });
  if (controller) controller.close();
  else {
    try {
      if (!popup.closed) popup.close();
    } catch {
      // The popup is already gone; there is nothing left to close.
    }
  }
}

/**
 * The opener side of the footer buttons. Only this origin is accepted; anything else —
 * including a malformed payload — is ignored. The popup's click handlers post through
 * `popup.opener`, so the event source is the opener's own window.
 */
export function onDeckNotesNavigate(listener: (direction: 1 | -1) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: MessageEvent): void => {
    if (!event.source) return;
    if (event.origin !== window.location.origin) return;
    const data: unknown = event.data;
    if (!data || typeof data !== "object") return;
    const type = (data as { type?: unknown }).type;
    if (type === "deck-notes:next") {
      listener(1);
    } else if (type === "deck-notes:prev") {
      listener(-1);
    }
  };
  window.addEventListener("message", handler);
  return () => {
    window.removeEventListener("message", handler);
  };
}
