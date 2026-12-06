import { describe, expect, it } from "vitest";
import { contrastRatio, INK_LADDER, PAPER_LADDER } from "@remo/model";
import {
  boxesFor,
  buildSlide,
  checkSlide,
  DECK_FORMATS,
  DECK_GRID,
  DECK_LAYOUTS,
  DECK_MARGIN,
  DECK_THEME_BY_ID,
  DECK_THEMES,
  DeckError,
  nextSlidePosition,
  TYPE_SCALE,
} from "./index.mjs";

const LAYOUT_IDS = [
  "title",
  "section",
  "title_text",
  "bullets",
  "two_columns",
  "image_text",
  "big_number",
  "quote",
];

function codeOf(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof DeckError ? error.code : `unexpected:${error.message}`;
  }
}

function codesOf(issues) {
  return issues.map((issue) => issue.code);
}

function layoutOf(id) {
  return DECK_LAYOUTS.find((layout) => layout.id === id);
}

describe("@remo/deck data (ADR-337)", () => {
  it("ships the six themes from the amendment", () => {
    expect(DECK_THEMES).toHaveLength(6);
    expect(DECK_THEMES.map((theme) => theme.id)).toEqual([
      "paper",
      "chalk",
      "mint",
      "peach",
      "graphite",
      "ink",
    ]);
    expect(DECK_THEME_BY_ID.paper).toMatchObject({
      paper: "#fffdf8",
      surface: "#f3f1ec",
      accent: "#1a6ad8",
      name: { ru: "Бумага", en: "Paper" },
    });
    expect(DECK_THEME_BY_ID.chalk).toMatchObject({
      paper: "#ffffff",
      surface: "#f3f1ec",
      accent: "#1e2136",
      name: { ru: "Мел", en: "Chalk" },
    });
    expect(DECK_THEME_BY_ID.mint).toMatchObject({
      paper: "#c8e8d4",
      surface: "#e3f3e9",
      accent: "#2b7f17",
      name: { ru: "Мята", en: "Mint" },
    });
    expect(DECK_THEME_BY_ID.peach).toMatchObject({
      paper: "#ffdcc6",
      surface: "#fff0e6",
      accent: "#c93e0a",
      name: { ru: "Персик", en: "Peach" },
    });
    expect(DECK_THEME_BY_ID.graphite).toMatchObject({
      paper: "#26241f",
      surface: "#35322c",
      accent: "#f2b94a",
      name: { ru: "Графит", en: "Graphite" },
    });
    expect(DECK_THEME_BY_ID.ink).toMatchObject({
      paper: "#1e2136",
      surface: "#2b2f48",
      accent: "#ff8a57",
      name: { ru: "Чернила", en: "Ink" },
    });
  });

  it("keeps both formats and the corrected 12-column grid", () => {
    expect(DECK_FORMATS["16:9"]).toMatchObject({ width: 1920, height: 1080 });
    expect(DECK_FORMATS["4:3"]).toMatchObject({ width: 1440, height: 1080 });
    expect(DECK_MARGIN).toBe(120);
    expect(DECK_GRID).toMatchObject({ columns: 12, gap: 24, width: { "16:9": 118, "4:3": 78 } });

    const columns16 = DECK_GRID.columns * DECK_GRID.width["16:9"] + 11 * DECK_GRID.gap;
    const columns43 = DECK_GRID.columns * DECK_GRID.width["4:3"] + 11 * DECK_GRID.gap;
    expect(columns16).toBe(1680);
    expect(columns43).toBe(1200);
    expect(DECK_FORMATS["16:9"].width - DECK_MARGIN * 2).toBe(columns16);
    expect(DECK_FORMATS["4:3"].width - DECK_MARGIN * 2).toBe(columns43);
  });

  it("defines eight layouts with slots, limits and boxes", () => {
    expect(DECK_LAYOUTS).toHaveLength(8);
    expect(DECK_LAYOUTS.map((layout) => layout.id)).toEqual(LAYOUT_IDS);

    for (const layout of DECK_LAYOUTS) {
      expect(layout.name.ru).toBeTruthy();
      expect(layout.name.en).toBeTruthy();
      expect(layout.slots.length).toBeGreaterThan(0);
      for (const slot of [...layout.slots, ...layout.decor]) {
        expect(layout.boxes[slot.name]).toBeDefined();
      }
    }

    expect(layoutOf("title").slots.map((slot) => [slot.name, slot.max])).toEqual([
      ["title", 60],
      ["subtitle", 120],
    ]);
    expect(layoutOf("section").slots.map((slot) => [slot.name, slot.max])).toEqual([
      ["number", 3],
      ["title", 60],
    ]);
    expect(layoutOf("title_text").slots.map((slot) => [slot.name, slot.max])).toEqual([
      ["title", 60],
      ["body", 300],
    ]);
    expect(layoutOf("title_text").slots[1].maxLines).toBe(8);
    expect(layoutOf("bullets").slots[1]).toMatchObject({ min: 2, max: 6, itemMax: 55 });
    expect(layoutOf("two_columns").slots.map((slot) => slot.max)).toEqual([40, 24, 140, 24, 140]);
    expect(layoutOf("image_text").slots.map((slot) => slot.type)).toEqual([
      "text",
      "image",
      "markdown",
    ]);
    expect(layoutOf("big_number").slots.map((slot) => [slot.name, slot.max])).toEqual([
      ["value", 8],
      ["label", 60],
      ["note", 120],
    ]);
    expect(layoutOf("quote").slots.map((slot) => [slot.name, slot.max])).toEqual([
      ["quote", 200],
      ["author", 60],
    ]);
    expect(TYPE_SCALE).toMatchObject({ title: 88, subtitle: 56, body: 40, caption: 28 });
    expect(TYPE_SCALE.bigNumber).toBe(240);
    expect(TYPE_SCALE.sectionNumber).toBe(240);
  });

  it("derives 16:9 and 4:3 boxes from the same fractions", () => {
    const wide = boxesFor("title", "16:9");
    const tall = boxesFor("title", "4:3");
    const fraction = layoutOf("title").boxes.title;
    const fraction43 = layoutOf("title").boxes43.title;

    expect(wide.title.width).toBeCloseTo(fraction.w * 1680);
    expect(tall.title.width).toBeCloseTo(fraction43.w * 1200);
    expect(wide.title.height).toBeCloseTo(fraction.h * 840);
    expect(tall.title.height).toBeCloseTo(fraction43.h * 840);
    expect(wide.title.x).not.toBe(tall.title.x);

    // 4:3 columns are 576 × 440, not the 16:9 816 × 332 plates.
    const columns = boxesFor("two_columns", "4:3");
    expect(columns["left-plate"].width).toBeCloseTo(576);
    expect(columns["left-plate"].height).toBeCloseTo(440, 0);
  });
});

describe("@remo/deck builder (ADR-337)", () => {
  it("builds a title slide in both formats with one type scale", () => {
    const slots = { title: "Ремука", subtitle: "Одна колода, один формат" };
    const wide = buildSlide({ layout: "title", slots, format: "16:9", themeId: "paper" });
    const tall = buildSlide({ layout: "title", slots, format: "4:3", themeId: "paper" });

    expect(wide.frame).toEqual({ x: 960, y: 540, width: 1920, height: 1080 });
    expect(tall.frame).toEqual({ x: 720, y: 540, width: 1440, height: 1080 });
    expect(wide.name).toEqual({ ru: "Титул", en: "Title" });
    expect(wide.children.map((child) => child.slot)).toEqual(["accent", "title", "subtitle"]);
    expect(wide.children.find((child) => child.slot === "title").style.fontSize).toBe(88);
    expect(tall.children.find((child) => child.slot === "title").style.fontSize).toBe(88);
    expect(wide.children.find((child) => child.slot === "title").width).toBeGreaterThan(tall.children.find((child) => child.slot === "title").width);
    expect(wide.children.find((child) => child.slot === "title").x).not.toBe(tall.children.find((child) => child.slot === "title").x);
  });

  it("reserves a second two-column title line instead of covering the cards", () => {
    const short = buildSlide({
      layout: "two_columns",
      slots: { title: "Было и стало", leftHeading: "До", left: "Слева", rightHeading: "После", right: "Справа" },
      format: "4:3",
      themeId: "paper",
    });
    const long = buildSlide({
      layout: "two_columns",
      slots: {
        title: "Что меняется после запуска",
        leftHeading: "До",
        left: "Слева",
        rightHeading: "После",
        right: "Справа",
      },
      format: "4:3",
      themeId: "paper",
    });
    const title = (slide) => slide.children.find((child) => child.slot === "title");
    const plate = (slide) => slide.children.find((child) => child.slot === "left-plate");
    expect(title(long).height).toBeGreaterThan(title(short).height);
    expect(title(long).y + title(long).height / 2).toBeLessThan(plate(long).y - plate(long).height / 2);
  });

  it("builds two columns with deck-surface plates underneath the text", () => {
    const build = (format) =>
      buildSlide({
        layout: "two_columns",
        slots: { title: "План", leftHeading: "Было", left: "Слева", rightHeading: "Стало", right: "Справа" },
        format,
        themeId: "mint",
      });
    const wide = build("16:9");
    const tall = build("4:3");

    for (const slide of [wide, tall]) {
      const plates = slide.children.filter((child) => child.style.fillColor === "deck-surface");
      expect(plates).toHaveLength(2);
      expect(plates.every((plate) => plate.type === "shape")).toBe(true);
      expect(slide.children.filter((child) => child.type === "text")).toHaveLength(5);
      expect(plates[0].width).toBeGreaterThan(480);
    }
    expect(tall.children.find((child) => child.slot === "left").style.fontSize).toBe(
      wide.children.find((child) => child.slot === "left").style.fontSize,
    );
    expect(wide.children.find((child) => child.slot === "left").width).toBeGreaterThan(
      tall.children.find((child) => child.slot === "left").width,
    );
  });

  it("builds an image-and-text slide with fileId and alt in both formats", () => {
    const build = (format) =>
      buildSlide({
        layout: "image_text",
        slots: {
          title: "Фото",
          image: { fileId: "file_123", alt: "Кот на клавиатуре" },
          body: "**Текст** справа",
        },
        format,
        themeId: "graphite",
      });
    const wide = build("16:9");
    const tall = build("4:3");

    for (const slide of [wide, tall]) {
      const image = slide.children.find((child) => child.slot === "image");
      expect(image).toMatchObject({
        type: "image",
        fileId: "file_123",
        alt: "Кот на клавиатуре",
      });
      const body = slide.children.find((child) => child.slot === "body");
      expect(body.markdown).toBe("**Текст** справа");
      expect(image.x + image.width / 2).toBeLessThan(body.x - body.width / 2);
      expect(image.style.fontSize).toBeUndefined();
    }
    expect(wide.children.find((child) => child.slot === "image").width).toBeGreaterThan(
      tall.children.find((child) => child.slot === "image").width,
    );
  });

  it("uses accent roles, never a theme hex", () => {
    const section = buildSlide({
      layout: "section",
      slots: { number: "04", title: "Раздел" },
      format: "16:9",
      themeId: "peach",
    });
    expect(section.children.find((child) => child.slot === "number").style).toMatchObject({
      fontSize: 240,
      color: "deck-accent",
      textAlign: "center",
    });

    const bigNumber = buildSlide({
      layout: "big_number",
      slots: { value: "42", label: "Ответ", note: "На главный вопрос" },
      format: "16:9",
      themeId: "graphite",
    });
    expect(bigNumber.children.find((child) => child.slot === "value").style).toMatchObject({
      fontSize: 240,
      color: "deck-accent",
    });

    const quote = buildSlide({
      layout: "quote",
      slots: { quote: "Простота — это сложно", author: "Кто-то" },
      format: "16:9",
      themeId: "ink",
    });
    const mark = quote.children.find((child) => child.slot === "accent");
    expect(mark.type).toBe("shape");
    expect(mark.style.fillColor).toBe("deck-accent");
    expect(JSON.stringify(quote)).not.toContain(DECK_THEME_BY_ID.ink.accent);
  });

  it("moves the frame origin but keeps children relative to the content area", () => {
    const atOrigin = buildSlide({
      layout: "title",
      slots: { title: "A" },
      format: "16:9",
      origin: { x: 960, y: 540 },
    });
    const moved = buildSlide({
      layout: "title",
      slots: { title: "A" },
      format: "16:9",
      origin: { x: 2960, y: 540 },
    });

    expect(moved.frame.x - atOrigin.frame.x).toBe(2000);
    expect(moved.children[0].x - atOrigin.children[0].x).toBe(2000);
    expect(moved.children[0].y).toBe(atOrigin.children[0].y);
  });

  it("rejects unknown or over-limit slots", () => {
    const build = (layout, slots) =>
      buildSlide({ layout, slots, format: "16:9", themeId: "paper" });

    expect(codeOf(() => build("title", { title: "x".repeat(61) }))).toBe("SLOT_TOO_LONG");
    expect(codeOf(() => build("title", { title: "ok", extra: "no" }))).toBe("UNKNOWN_SLOT");
    expect(codeOf(() => build("section", { number: "1234", title: "T" }))).toBe("SLOT_TOO_LONG");
    expect(codeOf(() => build("bullets", { title: "T", bullets: Array(7).fill("x") }))).toBe(
      "BULLETS_TOO_MANY",
    );
    expect(codeOf(() => build("bullets", { title: "T", bullets: ["one"] }))).toBe(
      "BULLETS_TOO_FEW",
    );
    expect(codeOf(() => build("bullets", { title: "T", bullets: ["x".repeat(91), "y"] }))).toBe(
      "SLOT_TOO_LONG",
    );
    expect(
      codeOf(() =>
        build("title_text", { title: "T", body: Array(9).fill("line").join("\n") }),
      ),
    ).toBe("SLOT_TOO_MANY_LINES");
    expect(codeOf(() => build("image_text", { title: "T", image: { fileId: "file" }, body: "B" }))).toBe(
      "BAD_SLOT",
    );
    expect(codeOf(() => build("title", { title: "ok" }))).toBeNull();
    expect(codeOf(() => buildSlide({ layout: "nope", slots: {}, format: "16:9", themeId: "paper" }))).toBe(
      "UNKNOWN_LAYOUT",
    );
    expect(codeOf(() => build("title", { title: "ok" }))).toBeNull();
    expect(
      codeOf(() => buildSlide({ layout: "title", slots: {}, format: "1:1", themeId: "paper" })),
    ).toBe("UNKNOWN_FORMAT");
    expect(
      codeOf(() => buildSlide({ layout: "title", slots: {}, format: "16:9", themeId: "neon" })),
    ).toBe("UNKNOWN_THEME");
  });
});

describe("@remo/deck checks (ADR-337)", () => {
  it("reports an empty slide as one issue", () => {
    expect(checkSlide({ layout: "title", slots: {} })).toEqual([
      { code: "SLIDE_EMPTY", slot: null, message: "the slide has no content" },
    ]);
  });

  it("reports missing required slots", () => {
    const issues = checkSlide({ layout: "title", slots: { subtitle: "Only a subtitle" } });
    expect(codesOf(issues)).toContain("SLOT_REQUIRED");
    expect(issues.find((issue) => issue.code === "SLOT_REQUIRED").slot).toBe("title");
  });

  it("reports over-limit text and too many bullets", () => {
    expect(
      codesOf(checkSlide({ layout: "title", slots: { title: "x".repeat(61) } })),
    ).toContain("SLOT_TOO_LONG");
    expect(
      codesOf(
        checkSlide({
          layout: "bullets",
          slots: { title: "T", bullets: ["a", "b", "c", "d", "e", "f", "g"] },
        }),
      ),
    ).toContain("BULLETS_TOO_MANY");
    expect(
      codesOf(checkSlide({ layout: "bullets", slots: { title: "T", bullets: ["one"] } })),
    ).toContain("BULLETS_TOO_FEW");
  });

  it("reports accent text below 56", () => {
    const section = layoutOf("section");
    const custom = {
      ...section,
      slots: section.slots.map((slot) =>
        slot.name === "number" ? { ...slot, style: { ...slot.style, fontSize: 40 } } : slot,
      ),
    };
    const issues = checkSlide({ layout: custom, slots: { number: "04", title: "Раздел" } });
    expect(codesOf(issues)).toContain("ACCENT_TOO_SMALL");
    expect(issues.find((issue) => issue.code === "ACCENT_TOO_SMALL").slot).toBe("number");
  });

  it("passes a complete slide", () => {
    expect(
      checkSlide({
        layout: "two_columns",
        slots: { title: "План", leftHeading: "Было", left: "Слева", rightHeading: "Стало", right: "Справа" },
      }),
    ).toEqual([]);
  });
});

describe("@remo/deck placement (ADR-337)", () => {
  it("starts at the format centre when the deck is empty", () => {
    expect(nextSlidePosition({ frames: [], width: 1920, height: 1080 })).toEqual({
      x: 960,
      y: 540,
    });
    expect(nextSlidePosition({ frames: [], width: 1440, height: 1080 })).toEqual({
      x: 720,
      y: 540,
    });
  });

  it("sits right of the rightmost slide and steps over an occupied box", () => {
    const frames = [
      { x: 960, y: 540, width: 1920, height: 1080 },
      // A narrow frame further right whose wide neighbour still reaches into the first
      // candidate, so the loop has to step once.
      { x: 1200, y: 540, width: 300, height: 200 },
    ];
    const position = nextSlidePosition({ frames, width: 1920, height: 1080 });
    expect(position).toEqual({ x: 4550, y: 540 });

    const candidate = { ...position, width: 1920, height: 1080 };
    const touches = frames.some(
      (frame) =>
        Math.abs(candidate.x - frame.x) < (candidate.width + frame.width) / 2 &&
        Math.abs(candidate.y - frame.y) < (candidate.height + frame.height) / 2,
    );
    expect(touches).toBe(false);
  });

  it("does not wrap into a second row", () => {
    const frames = [{ x: 960, y: 540, width: 1920, height: 1080 }];
    const position = nextSlidePosition({ frames, width: 1920, height: 1080, gap: 160 });
    expect(position.y).toBe(540);
    expect(position.x).toBe(3040);
  });

  it("rejects a bad gap, size or frame", () => {
    expect(codeOf(() => nextSlidePosition({ frames: [], width: 0, height: 1080 }))).toBe(
      "BAD_INPUT",
    );
    expect(
      codeOf(() => nextSlidePosition({ frames: [], width: 1920, height: 1080, gap: -1 })),
    ).toBe("BAD_INPUT");
    expect(
      codeOf(() =>
        nextSlidePosition({ frames: [{ x: 0, y: 0, width: 0, height: 1080 }], width: 1920, height: 1080 }),
      ),
    ).toBe("BAD_INPUT");
  });
});

describe("@remo/deck theme contrast (ADR-337 amendment)", () => {
  // The numbers the designer measured with the same WCAG formula as `ink.ts`. Text and
  // muted are chosen by `ink`, not stored; the accent is the theme value and is allowed
  // only on text at 56 px or larger.
  const expected = {
    paper: { text: 15.6, muted: 5.6, accent: 5.0 },
    chalk: { text: 15.8, muted: 5.7, accent: 15.8 },
    mint: { text: 12.0, muted: 7.5, accent: 3.8 },
    peach: { text: 12.3, muted: 7.7, accent: 3.9 },
    graphite: { text: 14.0, muted: 6.9, accent: 8.7 },
    ink: { text: 14.3, muted: 7.1, accent: 6.8 },
  };

  it("keeps the six palettes readable", () => {
    for (const theme of DECK_THEMES) {
      const want = expected[theme.id];
      // The light paper takes the ink ladder; the dark paper takes the paper ladder.
      const light = contrastRatio(INK_LADDER[0], theme.paper) > contrastRatio(PAPER_LADDER[0], theme.paper);
      const ladder = light ? INK_LADDER : PAPER_LADDER;
      const text = ladder[0];
      // Muted is the lightest rung that still clears 4.5:1, matching the designer's table.
      const muted = [...ladder].reverse().find((rung) => contrastRatio(rung, theme.paper) >= 4.5);
      expect(muted).toBeDefined();
      expect(contrastRatio(text, theme.paper)).toBeCloseTo(want.text, 1);
      expect(contrastRatio(muted, theme.paper)).toBeCloseTo(want.muted, 1);
      expect(contrastRatio(theme.accent, theme.paper)).toBeCloseTo(want.accent, 1);
    }
  });

  it("only allows the accent on large text", () => {
    expect(TYPE_SCALE.sectionNumber).toBeGreaterThanOrEqual(56);
    expect(TYPE_SCALE.bigNumber).toBeGreaterThanOrEqual(56);
    const small = buildSlide({
      layout: "section",
      slots: { number: "1", title: "T" },
      format: "16:9",
    });
    // The builder emits the role; the render context resolves it. The size is what the
    // check can enforce here.
    expect(small.children.find((child) => child.slot === "number").style.fontSize).toBeGreaterThanOrEqual(56);
  });
});
