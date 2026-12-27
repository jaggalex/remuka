import { enTourDraft, ruTourDraft } from "./i18n/tourDraft";
import { enTourFeedback, ruTourFeedback } from "./i18n/tourFeedback";
import { enTourGuest, ruTourGuest } from "./i18n/tourGuest";
import { enPublish, ruPublish } from "./i18n/tourPublish";
import { enTourAuthor, ruTourAuthor } from "./i18n/tourAuthor";
import { enTourPlayer, ruTourPlayer } from "./i18n/tourPlayer";
import { useHintCatalog, catalogueStrings, emptyCatalog, type Catalog } from "./hintCatalog";
import { hintStrings } from "./hintSlots";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { UiStringsProvider, type UiCountKey, type UiKey, type UiStrings } from "@remo/ui";
import { brandName } from "@remo/brand";
import { call } from "./apiCall";
import { NO_COMPLIANCE, readCompliance, type ComplianceInfo } from "./compliance";
import { readDocsOrigin } from "./docsLinks";
import { readLegalConfig, type LegalDocumentConfig } from "./legal/legalConfig";
import type { MoveInfo } from "./moveBanner";

export type Lang = "en" | "ru";

const STORAGE_KEY = "remo.lang";

/**
 * Every string the interface shows.
 *
 * One flat table rather than a file per language: a missing translation then fails
 * the type check at the point a key is added, and reviewing new wording means
 * looking at one place instead of hunting for literals in components.
 *
 * Keys are named after where they appear (`board.*`, `inspector.*`, `menu.*`), not
 * after the English text, so a wording change never renames a key.
 */
import { enCore } from "./i18n/en-core";
import { enChrome } from "./i18n/en-chrome";
import { enCollab } from "./i18n/en-collab";
import { enWork } from "./i18n/en-work";
import { enSection } from "./i18n/en-section";
import { enFlip } from "./i18n/en-flip";
import { enMail } from "./i18n/en-mail";
import { enBilling } from "./i18n/en-billing";
import { enImage } from "./i18n/en-image";
import { enStorage } from "./i18n/en-storage";
import { enSupport } from "./i18n/en-support";
import { enConsent } from "./i18n/en-consent";
import { enAccount } from "./i18n/en-account";
import { enLegal } from "./i18n/en-legal";
import { ruCore } from "./i18n/ru-core";
import { ruHome } from "./i18n/ru-home";
import { enHome } from "./i18n/en-home";
import { ruChrome } from "./i18n/ru-chrome";
import { ruCollab } from "./i18n/ru-collab";
import { ruWork } from "./i18n/ru-work";
import { ruSection } from "./i18n/ru-section";
import { ruFlip } from "./i18n/ru-flip";
import { ruMail } from "./i18n/ru-mail";
import { ruBilling } from "./i18n/ru-billing";
import { ruImage } from "./i18n/ru-image";
import { ruStorage } from "./i18n/ru-storage";
import { ruSupport } from "./i18n/ru-support";
import { ruConsent } from "./i18n/ru-consent";
import { ruAccount } from "./i18n/ru-account";
import { ruLegal } from "./i18n/ru-legal";
import { enOperator } from "./i18n/en-operator";
import { ruOperator } from "./i18n/ru-operator";
import { enMfa } from "./i18n/en-mfa";
import { ruMfa } from "./i18n/ru-mfa";
import { enVersion } from "./i18n/en-version";
import { ruVersion } from "./i18n/ru-version";
import { ruDeck } from "./i18n/ru-deck";
import { enDeck } from "./i18n/en-deck";

const en = {
  ...hintStrings("en"),
  ...enCore,
  ...enHome,
  ...enChrome,
  ...enCollab,
  ...enWork,
  ...enSection,
  ...enFlip,
  ...enMail,
  ...enBilling,
  ...enImage,
  ...enStorage,
  ...enSupport,
  ...enConsent,
  ...enAccount,
  ...enLegal,
  ...enOperator,
  ...enMfa,
  ...enVersion,
  ...enDeck,
  ...enTourAuthor,
  ...enTourPlayer,
  ...enTourGuest,
  ...enTourDraft,
  ...enTourFeedback,
  ...enPublish,
  "tour.entry": "Tours",
  "tour.loading": "Loading tours…",
  "tour.loadFailed": "Could not open tours",
  "tour.missingLink": "The tour or step is no longer available",
  "tour.retry": "Retry",
  "tour.dismiss": "Close",
};

type Key = keyof typeof en;
/** Every translation key, for code that builds labels dynamically (commands, menus). */
export type TranslationKey = Key;

const ru: Record<Key, string> = {
  ...hintStrings("ru"),
  ...ruCore,
  ...ruHome,
  ...ruChrome,
  ...ruCollab,
  ...ruWork,
  ...ruSection,
  ...ruFlip,
  ...ruMail,
  ...ruBilling,
  ...ruImage,
  ...ruStorage,
  ...ruSupport,
  ...ruConsent,
  ...ruAccount,
  ...ruLegal,
  ...ruOperator,
  ...ruMfa,
  ...ruVersion,
  ...ruDeck,
  ...ruTourAuthor,
  ...ruTourPlayer,
  ...ruTourGuest,
  ...ruTourDraft,
  ...ruTourFeedback,
  ...ruPublish,
  "tour.entry": "Экскурсии",
  "tour.loading": "Загружаем экскурсии…",
  "tour.loadFailed": "Не удалось открыть экскурсии",
  "tour.missingLink": "Экскурсия или шаг больше недоступны",
  "tour.retry": "Повторить",
  "tour.dismiss": "Закрыть",
};

const STRINGS: Record<Lang, Record<Key, string>> = { en, ru };

/**
 * Counted phrases, with the three forms Russian needs.
 *
 * English ignores `few`; Russian picks by the last two digits, which is the only
 * way to say "1 объект / 3 объекта / 11 объектов" without a special case at every
 * call site.
 */
export type CountKey =
  | "objects"
  /** For a phrase that takes the dative: "Голосование по 6 объектам". */
  | "objectsDative"
  | "matches"
  | "widgets"
  | "grants"
  | "selected"
  | "scalable"
  | "pinned"
  | "cards"
  | "columns"
  | "swimlanes"
  | "connectors"
  | "dsMembers"
  | "dsVotes"
  | "dsReplies"
  | "followers"
  /** Uploads on the canvas: "3 изображения" (§9.2). */
  | "images"
  /** Deck slides: "1 слайд / 3 слайда / 11 слайдов". */
  | "slides"
  /** Deck PDF pages, one per slide: "1 страница / 3 страницы". */
  | "pages"
  /** Rooms on the team home: "4 комнаты" (mockup App-Home). */
  | "rooms"
  /** Lines a copy, a cut or a duplicate could not take (ADR-373). */
  | "linesSkipped"
  | "linesStayed"
  | "linesLost";

const COUNTS: Record<Lang, Record<CountKey, [string, string, string]>> = {
  en: {
    objects: ["{n} object", "{n} objects", "{n} objects"],
    objectsDative: ["on {n} object", "on {n} objects", "on {n} objects"],
    matches: ["{n} match", "{n} matches", "{n} matches"],
    widgets: ["{n} widget", "{n} widgets", "{n} widgets"],
    grants: ["{n} grant", "{n} grants", "{n} grants"],
    selected: ["{n} selected", "{n} selected", "{n} selected"],
    scalable: ["{n} can be resized", "{n} can be resized", "{n} can be resized"],
    pinned: ["{n} pinned", "{n} pinned", "{n} pinned"],
    cards: ["{n} card", "{n} cards", "{n} cards"],
    columns: ["{n} column", "{n} columns", "{n} columns"],
    swimlanes: ["{n} swimlane", "{n} swimlanes", "{n} swimlanes"],
    connectors: ["{n} connector", "{n} connectors", "{n} connectors"],
    dsMembers: ["{n} member", "{n} members", "{n} members"],
    dsVotes: ["{n} vote", "{n} votes", "{n} votes"],
    dsReplies: ["{n} reply", "{n} replies", "{n} replies"],
    linesSkipped: [
      "{n} connector is not copied: it is copied only with both of its objects",
      "{n} connectors are not copied: they are copied only with both of their objects",
      "{n} connectors are not copied: they are copied only with both of their objects",
    ],
    linesStayed: [
      "{n} connector stays: it is cut only with both of its objects",
      "{n} connectors stay: they are cut only with both of their objects",
      "{n} connectors stay: they are cut only with both of their objects",
    ],
    linesLost: [
      "{n} connector is deleted and is not on the clipboard: only one of its objects was cut. ⌘Z brings it back",
      "{n} connectors are deleted and are not on the clipboard: only one object of each was cut. ⌘Z brings them back",
      "{n} connectors are deleted and are not on the clipboard: only one object of each was cut. ⌘Z brings them back",
    ],
    followers: ["{n} follower", "{n} followers", "{n} followers"],
    images: ["{n} image", "{n} images", "{n} images"],
    slides: ["{n} slide", "{n} slides", "{n} slides"],
    pages: ["{n} page", "{n} pages", "{n} pages"],
    rooms: ["{n} room", "{n} rooms", "{n} rooms"],
  },
  ru: {
    objects: ["{n} объект", "{n} объекта", "{n} объектов"],
    objectsDative: ["по {n} объекту", "по {n} объектам", "по {n} объектам"],
    matches: ["{n} совпадение", "{n} совпадения", "{n} совпадений"],
    widgets: ["{n} объект", "{n} объекта", "{n} объектов"],
    grants: ["{n} доступ", "{n} доступа", "{n} доступов"],
    selected: ["Выбрано: {n}", "Выбрано: {n}", "Выбрано: {n}"],
    scalable: ["{n} можно масштабировать", "{n} можно масштабировать", "{n} можно масштабировать"],
    pinned: ["{n} закреплён", "{n} закреплены", "{n} закреплены"],
    cards: ["{n} карточка", "{n} карточки", "{n} карточек"],
    columns: ["{n} колонка", "{n} колонки", "{n} колонок"],
    swimlanes: ["{n} дорожка", "{n} дорожки", "{n} дорожек"],
    connectors: ["{n} связь", "{n} связи", "{n} связей"],
    dsMembers: ["{n} участник", "{n} участника", "{n} участников"],
    dsVotes: ["{n} голос", "{n} голоса", "{n} голосов"],
    dsReplies: ["{n} ответ", "{n} ответа", "{n} ответов"],
    linesSkipped: [
      "{n} связь не скопирована: связь копируется только вместе с обоими объектами",
      "{n} связи не скопированы: связь копируется только вместе с обоими объектами",
      "{n} связей не скопировано: связь копируется только вместе с обоими объектами",
    ],
    linesStayed: [
      "{n} связь осталась: связь вырезается только вместе с обоими объектами",
      "{n} связи остались: связь вырезается только вместе с обоими объектами",
      "{n} связей осталось: связь вырезается только вместе с обоими объектами",
    ],
    linesLost: [
      "{n} связь удалена и не попала в буфер: вырезан только один её объект. Вернуть можно через ⌘Z",
      "{n} связи удалены и не попали в буфер: у каждой вырезан только один объект. Вернуть можно через ⌘Z",
      "{n} связей удалено, в буфер они не попали: у каждой вырезан только один объект. Вернуть можно через ⌘Z",
    ],
    followers: ["{n} подписчик", "{n} подписчика", "{n} подписчиков"],
    images: ["{n} изображение", "{n} изображения", "{n} изображений"],
    slides: ["{n} слайд", "{n} слайда", "{n} слайдов"],
    pages: ["{n} страница", "{n} страницы", "{n} страниц"],
    rooms: ["{n} комната", "{n} комнаты", "{n} комнат"],
  },
};

/** Object types as people read them, not as the document names them. */
const TYPE_NAMES: Record<Lang, Record<string, string>> = {
  en: {
    sticky_note: "Sticky note",
    card: "Card",
    kanban: "Kanban",
    shape: "Shape",
    frame: "Section",
    text: "Text",
    connector: "Connector",
    stamp: "Sticker",
    image: "Image",
    timer: "Timer",
    unsupported: "Object",
  },
  ru: {
    sticky_note: "Стикер",
    card: "Карточка",
    kanban: "Канбан",
    shape: "Фигура",
    frame: "Раздел",
    text: "Текст",
    connector: "Связь",
    stamp: "Наклейка",
    image: "Изображение",
    timer: "Таймер",
    unsupported: "Объект",
  },
};

const STATUS_NAMES: Record<Lang, Record<string, string>> = {
  en: { connecting: "connecting", connected: "connected", disconnected: "disconnected" },
  ru: { connecting: "подключение", connected: "на связи", disconnected: "нет связи" },
};

/**
 * Counted object names: "3 sticky notes, 1 shape" (ADR-120).
 *
 * The multi-selection names its content, and Russian needs the genitive singular/plural
 * for each noun ("3 стикера", "5 стикеров"). Same three forms as `COUNTS`, one row per
 * object type, so a new type is one line away from being countable.
 */
const TYPE_COUNTS: Record<Lang, Record<string, [string, string, string]>> = {
  en: {
    sticky_note: ["{n} sticky note", "{n} sticky notes", "{n} sticky notes"],
    card: ["{n} card", "{n} cards", "{n} cards"],
    kanban: ["{n} kanban", "{n} kanbans", "{n} kanbans"],
    shape: ["{n} shape", "{n} shapes", "{n} shapes"],
    frame: ["{n} section", "{n} sections", "{n} sections"],
    text: ["{n} text", "{n} texts", "{n} texts"],
    connector: ["{n} connector", "{n} connectors", "{n} connectors"],
    stamp: ["{n} sticker", "{n} stickers", "{n} stickers"],
    image: ["{n} image", "{n} images", "{n} images"],
    timer: ["{n} timer", "{n} timers", "{n} timers"],
    unsupported: ["{n} object", "{n} objects", "{n} objects"],
  },
  ru: {
    sticky_note: ["{n} стикер", "{n} стикера", "{n} стикеров"],
    card: ["{n} карточка", "{n} карточки", "{n} карточек"],
    kanban: ["{n} канбан", "{n} канбана", "{n} канбанов"],
    shape: ["{n} фигура", "{n} фигуры", "{n} фигур"],
    frame: ["{n} раздел", "{n} раздела", "{n} разделов"],
    text: ["{n} текст", "{n} текста", "{n} текстов"],
    connector: ["{n} связь", "{n} связи", "{n} связей"],
    stamp: ["{n} наклейка", "{n} наклейки", "{n} наклеек"],
    image: ["{n} изображение", "{n} изображения", "{n} изображений"],
    timer: ["{n} таймер", "{n} таймера", "{n} таймеров"],
    unsupported: ["{n} объект", "{n} объекта", "{n} объектов"],
  },
};

/**
 * Object names for the phrase «Голосование по …»: "по 6 стикерам".
 *
 * Russian needs the dative, which no counted form in `COUNTS` supplies for object types;
 * a history row then reads as a sentence instead of a numeral glued to a nominative noun.
 */
const TYPE_DATIVE: Record<Lang, Record<string, [string, string, string]>> = {
  en: {
    sticky_note: ["on {n} sticky note", "on {n} sticky notes", "on {n} sticky notes"],
    card: ["on {n} card", "on {n} cards", "on {n} cards"],
    kanban: ["on {n} kanban", "on {n} kanbans", "on {n} kanbans"],
    shape: ["on {n} shape", "on {n} shapes", "on {n} shapes"],
    frame: ["on {n} section", "on {n} sections", "on {n} sections"],
    text: ["on {n} text", "on {n} texts", "on {n} texts"],
    connector: ["on {n} connector", "on {n} connectors", "on {n} connectors"],
    stamp: ["on {n} sticker", "on {n} stickers", "on {n} stickers"],
    image: ["on {n} image", "on {n} images", "on {n} images"],
    timer: ["on {n} timer", "on {n} timers", "on {n} timers"],
    unsupported: ["on {n} object", "on {n} objects", "on {n} objects"],
  },
  ru: {
    sticky_note: ["по {n} стикеру", "по {n} стикерам", "по {n} стикерам"],
    card: ["по {n} карточке", "по {n} карточкам", "по {n} карточкам"],
    kanban: ["по {n} канбану", "по {n} канбанам", "по {n} канбанам"],
    shape: ["по {n} фигуре", "по {n} фигурам", "по {n} фигурам"],
    frame: ["по {n} разделу", "по {n} разделам", "по {n} разделам"],
    text: ["по {n} тексту", "по {n} текстам", "по {n} текстам"],
    connector: ["по {n} связи", "по {n} связям", "по {n} связям"],
    stamp: ["по {n} наклейке", "по {n} наклейкам", "по {n} наклейкам"],
    image: ["по {n} изображению", "по {n} изображениям", "по {n} изображениям"],
    timer: ["по {n} таймеру", "по {n} таймерам", "по {n} таймерам"],
    unsupported: ["по {n} объекту", "по {n} объектам", "по {n} объектам"],
  },
};

export function pluralForm(lang: Lang, n: number): 0 | 1 | 2 {
  if (lang === "en") return n === 1 ? 0 : 2;
  const last = n % 10;
  const lastTwo = n % 100;
  if (last === 1 && lastTwo !== 11) return 0;
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return 1;
  return 2;
}

/** Role names come from the product's `role.*`; every other @remo/ui key must exist as `ds.*`. */
type ProductRoleKey = "role.viewer" | "role.commenter" | "role.editor" | "role.coowner";
type DsKey<K extends string> = K extends ProductRoleKey ? never : `ds.${K}`;
// A key added to @remo/ui without a translation here fails the type check, not the UI.
void (en satisfies Record<DsKey<UiKey> | ProductRoleKey, string>);

const UI_COUNTS: Record<UiCountKey, CountKey> = { object: "objects", member: "dsMembers", vote: "dsVotes", reply: "dsReplies" };

/** A counted phrase in the form its number takes. */
export function countText(lang: Lang, key: CountKey, n: number): string {
  return interpolate(COUNTS[lang][key][pluralForm(lang, n)], { n });
}

/** Fill `{name}` placeholders. Exported so a test proves the real text, not a copy. */
export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

function initialLang(): Lang {
  // A shared link can carry the language, which is useful for a team that reads one
  // language and for screenshots; it wins over the stored choice.
  const fromQuery = new URLSearchParams(window.location.search).get("lang");
  if (fromQuery === "en" || fromQuery === "ru") return fromQuery;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "en" || stored === "ru") return stored;
  } catch {
    // Private mode can refuse storage; the browser language is still a good guess.
  }
  const preferred = navigator.languages?.[0] ?? navigator.language ?? "en";
  return preferred.toLowerCase().startsWith("ru") ? "ru" : "en";
}

interface I18nValue {
  lang: Lang;
  hints: Catalog;
  hintsReady: boolean;
  setLang: (lang: Lang) => void;
  /** The installation's own name from `REMO_PRODUCT_NAME`, or `null` for the brand. */
  productName: string | null;
  /** True on a test stand (`REMO_STAGE=1`); `/config` is the only source (ADR-261). */
  stickerVisuals: boolean;
  stage: boolean;
  /** The planned move from `/config`, or `null` when the installation is not moving. */
  move: MoveInfo | null;
  /** The compliance zone from `/config`; `none` until the service answers. */
  compliance: ComplianceInfo;
  /** The legal documents of this installation's zone from `/config`. */
  legal: readonly LegalDocumentConfig[];
  /**
   * The guide this installation links to, or `null` when it has none (ADR-284).
   * Every guide link is built from it with `docsHref`; nothing names a host.
   */
  docsOrigin: string | null;
  /** Re-read the registry after the server refused a stale acceptance (§4). */
  refreshLegal: () => Promise<readonly LegalDocumentConfig[]>;
  t: (key: Key, vars?: Record<string, string | number>) => string;
  count: (key: CountKey, n: number) => string;
  typeName: (type: string) => string;
  /** The same name counted: "3 стикера" for the multi-selection summary. */
  typeCount: (type: string, n: number) => string;
  /** The same name for «по …»: "по 6 стикерам". */
  typeDative: (type: string, n: number) => string;
  statusName: (status: string) => string;
  /** Adapter for <UiStringsProvider>: @remo/ui asks for keys, the words live here. */
  ui: UiStrings;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const catalogue = useHintCatalog(lang);
  const hintsReady = catalogue !== null;
  const hints = catalogue ?? emptyCatalog;
  const wording = useMemo(() => catalogueStrings(hints), [hints]);
  // One image serves every installation, so the instance's own name arrives from the
  // service rather than from the build (ADR-254 §3). Until it answers, the brand shows.
  const [productName, setProductName] = useState<string | null>(null);
  // A stand announces itself in one public answer, so the banner and `noindex` need no
  // second request. Production never receives the field and stays `false`.
  const [stickerVisuals, setStickerVisuals] = useState(false);
  const [stage, setStage] = useState(false);
  // The move notice is part of the same public answer, so one request carries both.
  const [move, setMove] = useState<MoveInfo | null>(null);
  // The cookie rules belong to the installation, not to the reader: `/config` is the one
  // source, and nothing is shown until stage 4 reads this (ADR-255 §3).
  const [compliance, setCompliance] = useState<ComplianceInfo>(NO_COMPLIANCE);
  // The registry of the installation, not of the reader: a form cannot invent a document
  // and a link cannot point at another zone (§2, §4).
  const [legal, setLegal] = useState<readonly LegalDocumentConfig[]>([]);
  // The guide belongs to the installation too: `/config` names it, and an absent answer
  // means no guide at all, never the cloud's (ADR-284).
  const [docsOrigin, setDocsOrigin] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    call<{
      productName?: string | null;
      move?: MoveInfo | null;
      compliance?: unknown;
      legal?: unknown;
      docs?: unknown;
      stickerVisuals?: unknown;
      stage?: unknown;
    }>("/config")
      .then((config) => {
        if (cancelled) return;
        setProductName(config.productName ?? null);
        setStickerVisuals(config.stickerVisuals === true);
        setStage(config.stage === true);
        setMove(config.move ?? null);
        setCompliance(readCompliance(config.compliance));
        setLegal(readLegalConfig(config.legal));
        setDocsOrigin(readDocsOrigin(config.docs));
      })
      .catch(() => {
        // A missing config route is not an error: the brand name is the default.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Ask `/config` again after a refused acceptance. The registry is the only place a new
   * revision appears, so a client that saw `LEGAL_VERSION_CHANGED` reads it once more and
   * shows the text it is actually being asked to accept (§4).
   */
  const refreshLegal = useCallback(async () => {
    const config = await call<{ legal?: unknown }>("/config");
    const next = readLegalConfig(config.legal);
    setLegal(next);
    return next;
  }, []);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    // A `?lang=` in the address is a one-off override. Drop it once the person
    // chooses explicitly, or the next reload would read the stale address and
    // silently switch the interface back.
    const url = new URL(window.location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.delete("lang");
      window.history.replaceState(null, "", url);
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Persisting the choice is a convenience, not a requirement.
    }
  }, []);

  // Screen readers and hyphenation both read this.
  useEffect(() => {
    document.documentElement.lang = lang;
    // The tab title carries the public name; `index.html` has the English brand for the
    // moment before the first paint (ADR-254 §4.1).
    document.title = brandName({ locale: lang, productName });
  }, [lang, productName]);

  const value = useMemo<I18nValue>(
    () => ({
      hints, hintsReady,
      lang,
      setLang,
      productName,
      stickerVisuals,
      stage,
      move,
      compliance,
      legal,
      docsOrigin,
      refreshLegal,
      t: (key, vars) =>
        interpolate(wording[key] ?? STRINGS[lang][key], {
          product: brandName({ locale: lang, productName }),
          ...vars,
        }),
      count: (key, n) => countText(lang, key, n),
      typeName: (type) => TYPE_NAMES[lang][type] ?? type,
      typeCount: (type, n) => {
        const forms = TYPE_COUNTS[lang][type] ?? TYPE_COUNTS[lang].unsupported!;
        return interpolate(forms[pluralForm(lang, n)], { n });
      },
      typeDative: (type, n) => {
        const forms = TYPE_DATIVE[lang][type];
        if (!forms) return interpolate(COUNTS[lang].objectsDative[pluralForm(lang, n)], { n });
        return interpolate(forms[pluralForm(lang, n)], { n });
      },
      statusName: (status) => STATUS_NAMES[lang][status] ?? status,
      ui: {
        // Role names are the product's own (`role.*`); everything else is `ds.*`.
        t: (key: UiKey, vars) => interpolate(STRINGS[lang][(key.startsWith("role.") && key in STRINGS[lang] ? key : `ds.${key}`) as Key], vars),
        count: (key: UiCountKey, n) => interpolate(COUNTS[lang][UI_COUNTS[key]][pluralForm(lang, n)], { n }),
        locale: lang === "ru" ? "ru-RU" : "en-US",
      },
    }),
    [hints, hintsReady, wording, lang, setLang, productName, stickerVisuals, stage, move, compliance, legal, docsOrigin, refreshLegal],
  );

  return (
    <I18nContext.Provider value={value}>
      {/* @remo/ui asks for its own keys (`ds.*`) through the same table (ADR-124). */}
      <UiStringsProvider value={value.ui}>{children}</UiStringsProvider>
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside <I18nProvider>");
  return value;
}

/**
 * The compliance zone of this installation, for the notice and the banner (ADR-255 §4).
 *
 * Stage 4 is the caller; today the value is data only and shows nothing.
 */
export function useCompliance(): ComplianceInfo {
  return useI18n().compliance;
}

/**
 * The guide of this installation, or `null` (ADR-284).
 *
 * A component that links into the guide builds the address with `docsHref(docsOrigin, path)`
 * and renders the link only when that answers a string.
 */
export function useDocsOrigin(): string | null {
  return useI18n().docsOrigin;
}
