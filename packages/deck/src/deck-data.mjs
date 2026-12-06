/**
 * The deck data table: formats, themes, type scale and the eight layouts (ADR-337).
 *
 * Plain ESM with a hand-written declaration file, like `@remo/agent-plan`: the sync
 * service and the web app read one source without a build step. This module is data and
 * geometry only; `index.mjs` has the builder and the checks.
 *
 * Accent and surface travel as *roles*, not hex: `style.color = "deck-accent"` and
 * `style.fillColor = "deck-surface"` are resolved from `meta.deck_theme` by the render
 * context (ADR-337 amendment 06.12.2026). A client that does not know the role falls back
 * to Auto ink and the paper fill.
 */

export const DECK_FORMATS = Object.freeze({
  "16:9": Object.freeze({ id: "16:9", width: 1920, height: 1080 }),
  "4:3": Object.freeze({ id: "4:3", width: 1440, height: 1080 }),
});

export const DECK_FORMAT_IDS = Object.freeze(Object.keys(DECK_FORMATS));

/**
 * Six built-in themes (ADR-337 amendment). Paper is the slide, surface is a column or a
 * quote backing, accent is large text only. Text itself stays automatic (`ink()`).
 */
export const DECK_THEMES = Object.freeze([
  Object.freeze({
    id: "paper",
    paper: "#fffdf8",
    surface: "#f3f1ec",
    accent: "#1a6ad8",
    name: Object.freeze({ ru: "Бумага", en: "Paper" }),
  }),
  Object.freeze({
    id: "chalk",
    paper: "#ffffff",
    surface: "#f3f1ec",
    accent: "#1e2136",
    name: Object.freeze({ ru: "Мел", en: "Chalk" }),
  }),
  Object.freeze({
    id: "mint",
    paper: "#c8e8d4",
    surface: "#e3f3e9",
    accent: "#2b7f17",
    name: Object.freeze({ ru: "Мята", en: "Mint" }),
  }),
  Object.freeze({
    id: "peach",
    paper: "#ffdcc6",
    surface: "#fff0e6",
    accent: "#c93e0a",
    name: Object.freeze({ ru: "Персик", en: "Peach" }),
  }),
  Object.freeze({
    id: "graphite",
    paper: "#26241f",
    surface: "#35322c",
    accent: "#f2b94a",
    name: Object.freeze({ ru: "Графит", en: "Graphite" }),
  }),
  Object.freeze({
    id: "ink",
    paper: "#1e2136",
    surface: "#2b2f48",
    accent: "#ff8a57",
    name: Object.freeze({ ru: "Чернила", en: "Ink" }),
  }),
]);

export const DECK_THEME_BY_ID = Object.freeze(
  Object.fromEntries(DECK_THEMES.map((theme) => [theme.id, theme])),
);

export const DECK_MARGIN = 120;

/**
 * The 12-column grid inside the safe margin. The widths are the actual column widths;
 * 12 × 118 + 11 × 24 = 1680 and 12 × 78 + 11 × 24 = 1200 (ADR-337 amendment, grid
 * correction). Layout boxes are fractions, not column arithmetic: both formats derive
 * from one table and a theme never moves a box.
 */
export const DECK_GRID = Object.freeze({
  columns: 12,
  gap: 24,
  width: Object.freeze({ "16:9": 118, "4:3": 78 }),
});

export const TYPE_SCALE = Object.freeze({
  title: 88,
  subtitle: 56,
  body: 40,
  caption: 28,
  /** A big-number slide. */
  bigNumber: 240,
  /** A section number. */
  sectionNumber: 240,
});

/** Accent text below this size is a check failure (ADR-337 amendment). */
export const ACCENT_MIN = 56;

/** The image's accessible name is a name, not a paragraph (`spec/images.md` §3.2). */
export const MAX_ALT = 500;
export const MAX_FILE_ID = 200;

export class DeckError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DeckError";
    this.code = code;
  }
}

export function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function box(x, y, w, h) {
  return Object.freeze({ x, y, w, h });
}

function textSlot(name, max, required, role, fontSize, textAlign = "left", textVAlign = "top") {
  return Object.freeze({
    name,
    type: "text",
    max,
    required,
    style: Object.freeze({ role, fontSize, textAlign, textVAlign }),
  });
}

function markdownSlot(name, max, required) {
  return Object.freeze({
    name,
    type: "markdown",
    max,
    required,
    maxLines: 8,
    style: Object.freeze({ role: "body", fontSize: TYPE_SCALE.body, textAlign: "left", textVAlign: "top" }),
  });
}

function numberSlot(name, max, required, role, fontSize, accent = false) {
  return Object.freeze({
    name,
    type: "number",
    max,
    required,
    style: Object.freeze({
      role,
      fontSize,
      textAlign: "center",
      textVAlign: "middle",
      ...(accent ? { color: "deck-accent" } : {}),
    }),
  });
}

function bulletsSlot(name, max, min, itemMax, required) {
  return Object.freeze({
    name,
    type: "bullets",
    max,
    min,
    itemMax,
    required,
    style: Object.freeze({ role: "body", fontSize: TYPE_SCALE.body, textAlign: "left", textVAlign: "top" }),
  });
}

function imageSlot(name, required) {
  return Object.freeze({
    name,
    type: "image",
    /** The `alt` length; `fileId` is a bounded id, not prose. */
    max: MAX_ALT,
    required,
    style: Object.freeze({ role: "image" }),
  });
}

function surface(name, fraction) {
  return Object.freeze({
    name,
    type: "shape",
    style: Object.freeze({ role: "surface", fillColor: "deck-surface" }),
    box: fraction,
  });
}

function accentShape(name, fraction) {
  return Object.freeze({
    name,
    type: "shape",
    style: Object.freeze({ role: "accent", fillColor: "deck-accent" }),
    box: fraction,
  });
}

function accentText(name, content, fraction, fontSize) {
  return Object.freeze({
    name,
    type: "text",
    content,
    style: Object.freeze({ role: "accent", fontSize, color: "deck-accent" }),
    box: fraction,
  });
}

function layout(id, ru, en, slots, decor, fractions, fractions43 = fractions) {
  return Object.freeze({
    id,
    name: Object.freeze({ ru, en }),
    slots: Object.freeze(slots),
    decor: Object.freeze(decor),
    /** Named boxes as fractions of the content area; content and decoration share one map. */
    boxes: Object.freeze(fractions),
    /** 4:3 overrides; the only map whose slot widths/row heights differ by format. */
    boxes43: Object.freeze(fractions43),
  });
}

/**
 * Eight layouts (ADR-337, DESIGNER-BRIEF §“Восемь раскладок”).
 *
 * Slot `max` is characters, except bullets where `max`/`min` count items and `itemMax`
 * is characters per item. `required` is checked by `checkSlide`, not by the builder: a
 * partially filled slide is still buildable and can be reported as incomplete.
 */
export const DECK_LAYOUTS = Object.freeze([
  layout(
    "title",
    "Титул",
    "Title",
    [
      textSlot("title", 60, true, "title", TYPE_SCALE.title),
      textSlot("subtitle", 120, false, "body", TYPE_SCALE.body),
    ],
    [accentShape("accent", box(0, 0.214, 0.057, 0.0143))],
    {
      accent: box(0, 0.214, 0.057, 0.0143),
      title: box(0, 0.276, 0.857, 0.114),
      subtitle: box(0, 0.423, 0.714, 0.064),
    },
    {
      accent: box(0, 0.214, 0.08, 0.0143),
      title: box(0, 0.276, 1, 0.114),
      subtitle: box(0, 0.423, 1, 0.064),
    },
  ),
  layout(
    "section",
    "Раздел",
    "Section",
    [
      numberSlot("number", 3, true, "accent", TYPE_SCALE.sectionNumber, true),
      textSlot("title", 60, true, "title", TYPE_SCALE.title, "center"),
    ],
    [],
    {
      number: box(0, 0.295, 0.18, 0.286),
      title: box(0, 0.59, 0.857, 0.114),
    },
    {
      number: box(0, 0.295, 0.22, 0.286),
      title: box(0, 0.59, 1, 0.114),
    },
  ),
  layout(
    "title_text",
    "Заголовок и текст",
    "Title and text",
    [
      textSlot("title", 60, true, "title", TYPE_SCALE.title),
      markdownSlot("body", 300, true),
    ],
    [],
    {
      title: box(0, 0.02, 0.86, 0.2),
      body: box(0, 0.28, 0.82, 0.66),
    },
    {
      title: box(0, 0, 1, 0.229),
      body: box(0, 0.295, 1, 0.66),
    },
  ),
  layout(
    "bullets",
    "Список",
    "Bullets",
    [
      textSlot("title", 60, true, "title", TYPE_SCALE.title),
      bulletsSlot("bullets", 6, 2, 55, true),
    ],
    [],
    {
      title: box(0, 0.02, 0.86, 0.2),
      bullets: box(0, 0.28, 0.86, 0.66),
    },
    {
      title: box(0, 0, 1, 0.229),
      bullets: box(0, 0.181, 1, 0.66),
    },
  ),
  layout(
    "two_columns",
    "Две колонки",
    "Two columns",
    [
      textSlot("title", 40, true, "title", TYPE_SCALE.title),
      textSlot("leftHeading", 24, true, "body", TYPE_SCALE.body),
      textSlot("left", 140, true, "body", TYPE_SCALE.body),
      textSlot("rightHeading", 24, true, "body", TYPE_SCALE.body),
      textSlot("right", 140, true, "body", TYPE_SCALE.body),
    ],
    [surface("left-plate", box(0, 0.27, 0.47, 0.62)), surface("right-plate", box(0.53, 0.27, 0.47, 0.62))],
    {
      title: box(0, 0.02, 0.86, 0.2),
      "left-plate": box(0, 0.27, 0.47, 0.62),
      "right-plate": box(0.53, 0.27, 0.47, 0.62),
      leftHeading: box(0.035, 0.31, 0.4, 0.07),
      left: box(0.035, 0.39, 0.4, 0.45),
      rightHeading: box(0.565, 0.31, 0.4, 0.07),
      right: box(0.565, 0.39, 0.4, 0.45),
    },
    {
      title: box(0, 0, 1, 0.114),
      "left-plate": box(0, 0.181, 0.48, 0.524),
      "right-plate": box(0.52, 0.181, 0.48, 0.524),
      leftHeading: box(0.04, 0.238, 0.4, 0.064),
      left: box(0.04, 0.326, 0.4, 0.193),
      rightHeading: box(0.56, 0.238, 0.4, 0.064),
      right: box(0.56, 0.326, 0.4, 0.193),
    },
  ),
  layout(
    "image_text",
    "Картинка и текст",
    "Image and text",
    [
      textSlot("title", 40, true, "title", TYPE_SCALE.title),
      imageSlot("image", true),
      markdownSlot("body", 200, true),
    ],
    [],
    {
      title: box(0, 0.02, 0.86, 0.2),
      image: box(0, 0.27, 0.46, 0.66),
      body: box(0.52, 0.3, 0.48, 0.6),
    },
  ),
  layout(
    "big_number",
    "Большая цифра",
    "Big number",
    [
      numberSlot("value", 8, true, "accent", TYPE_SCALE.bigNumber, true),
      textSlot("label", 60, true, "subtitle", TYPE_SCALE.subtitle, "center"),
      textSlot("note", 120, false, "caption", TYPE_SCALE.caption, "center"),
    ],
    [],
    {
      value: box(0, 0.12, 0.9, 0.4),
      label: box(0, 0.55, 0.82, 0.18),
      note: box(0, 0.77, 0.74, 0.14),
    },
  ),
  layout(
    "quote",
    "Цитата",
    "Quote",
    [
      textSlot("quote", 200, true, "subtitle", TYPE_SCALE.subtitle, "center"),
      textSlot("author", 60, false, "caption", TYPE_SCALE.caption, "center"),
    ],
    [accentShape("accent", box(0, 0.28, 0.0071, 0.32))],
    {
      accent: box(0, 0.28, 0.0071, 0.32),
      quote: box(0.045, 0.28, 0.8, 0.32),
      author: box(0.045, 0.64, 0.5, 0.08),
    },
    {
      accent: box(0, 0.28, 0.01, 0.32),
      quote: box(0.045, 0.28, 0.91, 0.32),
      author: box(0.045, 0.64, 0.6, 0.08),
    },
  ),
]);

export const DECK_LAYOUT_BY_ID = Object.freeze(
  Object.fromEntries(DECK_LAYOUTS.map((record) => [record.id, record])),
);

export function resolveLayout(value) {
  if (typeof value === "string") {
    const found = DECK_LAYOUT_BY_ID[value];
    if (!found) throw new DeckError("UNKNOWN_LAYOUT", `unknown layout ${value}`);
    return found;
  }
  if (!isRecord(value) || !Array.isArray(value.slots) || !isRecord(value.boxes)) {
    throw new DeckError("UNKNOWN_LAYOUT", "layout must be a layout id or a layout record");
  }
  return value;
}

export function resolveFormat(value) {
  const format = DECK_FORMATS[value];
  if (!format) throw new DeckError("UNKNOWN_FORMAT", `unknown deck format ${String(value)}`);
  return format;
}

export function resolveTheme(value) {
  const theme = DECK_THEME_BY_ID[value];
  if (!theme) throw new DeckError("UNKNOWN_THEME", `unknown deck theme ${String(value)}`);
  return theme;
}

export function isBlank(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (isRecord(value)) return !value.fileId && !value.alt;
  return false;
}

export function widgetStyle(style) {
  const out = {};
  if (style.fontSize !== undefined) out.fontSize = style.fontSize;
  if (style.color !== undefined) out.color = style.color;
  if (style.fillColor !== undefined) out.fillColor = style.fillColor;
  if (style.textAlign !== undefined) out.textAlign = style.textAlign;
  if (style.textVAlign !== undefined) out.textVAlign = style.textVAlign;
  return out;
}

function contentArea(format) {
  const spec = resolveFormat(format);
  return {
    x: DECK_MARGIN,
    y: DECK_MARGIN,
    width: spec.width - DECK_MARGIN * 2,
    height: spec.height - DECK_MARGIN * 2,
  };
}

/**
 * Absolute, centre-anchored boxes for every content and decoration slot of a layout.
 *
 * The fractions are relative to the content area inside the 120 margin, so the same
 * table produces 1680 × 840 at 16:9 and 1200 × 840 at 4:3.
 */
export function boxesFor(layoutId, format) {
  const record = resolveLayout(layoutId);
  const area = contentArea(format);
  const out = {};
  const fractions = format === "4:3" ? record.boxes43 : record.boxes;
  for (const [name, fraction] of Object.entries(fractions)) {
    const width = fraction.w * area.width;
    const height = fraction.h * area.height;
    out[name] = {
      x: area.x + fraction.x * area.width + width / 2,
      y: area.y + fraction.y * area.height + height / 2,
      width,
      height,
    };
  }
  return out;
}
