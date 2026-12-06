import { describe, expect, it } from "vitest";
import { boxesFor, DECK_LAYOUTS, type DeckFormatId } from "@remo/deck";
import { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { createDeckSlide } from "./createSlide";
import { checkDeck, DECK_MAX_WORDS, DECK_MIN_FONT, type DeckIssue } from "./checkDeck";

/**
 * A deterministic measuring context: half an em per character.
 *
 * No browser canvas is involved, so the rules that need metrics are still exercised in
 * the node test run. The real painter's family and sizes are passed through the same
 * `@remo/canvas` layout helpers; only the glyph widths are simplified.
 */
function measure(): CanvasRenderingContext2D {
  const ctx = {
    font: "16px sans-serif",
    measureText(text: string): TextMetrics {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? 16);
      return { width: [...text].length * size * 0.5 } as TextMetrics;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function frame(overrides: Partial<Widget> = {}): Widget {
  return {
    id: "frame",
    type: "frame",
    parentId: null,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    ...overrides,
  };
}

function text(id: string, overrides: Partial<Widget> = {}): Widget {
  return {
    id,
    type: "text",
    parentId: "frame",
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    content: "Hello",
    style: { fontSize: 40 },
    ...overrides,
  };
}

function run(
  widgets: Widget[],
  slides: string[] = ["frame"],
  format: DeckFormatId = "16:9",
): DeckIssue[] {
  return checkDeck({ widgets, slides, format, measure: measure() });
}

function kinds(issues: DeckIssue[]): string[] {
  return issues.map((issue) => issue.kind);
}

describe("checkDeck (ADR-337, BUILD-BRIEF §11)", () => {
  it("passes a clean slide and its content", () => {
    expect(run([frame(), text("title")])).toEqual([]);
  });

  it("uses the same slide in 4:3 without an off-format warning", () => {
    expect(run([frame({ width: 1440 }), text("title")], ["frame"], "4:3")).toEqual([]);
  });

  it("flags a frame that does not match the deck format", () => {
    const issues = run([frame({ width: 1440 }), text("title")]);
    expect(kinds(issues)).toEqual(["offFormat"]);
    expect(issues[0]).toMatchObject({
      slideId: "frame",
      slideIndex: 1,
      severity: "warning",
      objectIds: ["frame"],
      messageKey: "deck.check.offFormat",
    });
  });

  it("flags an object outside its slide frame and carries its bounds", () => {
    const issues = run([frame(), text("title", { x: 900, y: 0 })]);
    expect(kinds(issues)).toEqual(["outsideFrame"]);
    expect(issues[0]!.objectIds).toEqual(["title"]);
    expect(issues[0]!.values).toEqual({
      name: "Hello",
      x: 700,
      y: -50,
      width: 400,
      height: 100,
    });
    expect(issues[0]!.severity).toBe("error");
  });

  it("flags text that does not fit its box", () => {
    const issues = run([
      frame(),
      text("body", {
        height: 40,
        content: "one two three four five six seven eight nine ten",
      }),
    ]);
    expect(kinds(issues)).toEqual(["textOverflow"]);
    expect(issues[0]!.objectIds).toEqual(["body"]);
  });

  it("does not mistake the designed layout box for an overflow", () => {
    const titleBox = boxesFor("title", "16:9").title!;
    const title: Widget = {
      id: "title",
      type: "text",
      parentId: "frame",
      ...titleBox,
      content: "Hello",
      style: { fontSize: 88 },
    };
    expect(run([frame({ x: 960, y: 540 }), title])).toEqual([]);

    const numberBox = boxesFor("section", "16:9").number!;
    const number: Widget = {
      id: "number",
      type: "text",
      parentId: "frame",
      ...numberBox,
      content: "01",
      style: { fontSize: 240 },
    };
    expect(run([frame({ x: 960, y: 540 }), number])).toEqual([]);
  });

  it("leaves every generated layout clean except the image placeholder", () => {
    for (const layout of DECK_LAYOUTS) {
      const board = new BoardDocument();
      const { frameId } = createDeckSlide(board, {
        layout: layout.id,
        format: "16:9",
        themeId: "paper",
        lang: "ru",
      });
      const issues = checkDeck({
        slides: [frameId],
        widgets: board.snapshot().widgets,
        format: "16:9",
        measure: measure(),
      });
      const unexpected = issues.filter(
        (issue) => !(layout.id === "image_text" && issue.kind === "missingImage"),
      );
      expect(unexpected, layout.id).toEqual([]);
    }
  });

  it("measures block text through the shared block layout", () => {
    const issues = run([
      frame(),
      text("body", {
        height: 40,
        content: "Heading",
        lines: [
          {
            runs: [{ text: "Heading" }],
            block: "h1",
            indent: 0,
            checked: false,
          },
        ],
      }),
    ]);
    expect(kinds(issues)).toContain("textOverflow");
  });

  it("flags a font below the deck type scale minimum", () => {
    const issues = run([frame(), text("small", { style: { fontSize: 16 } })]);
    expect(kinds(issues)).toEqual(["fontTooSmall"]);
    expect(issues[0]!.objectIds).toEqual(["small"]);
    expect(issues[0]!.values).toMatchObject({ size: 16 });
    expect(DECK_MIN_FONT).toBe(24);
  });

  it("reads a fitted widget's font in deck points, not raw canvas units", () => {
    const slide = text("sticky-slide", {
      parentId: null,
      width: 400,
      height: 100,
      content: "Hi",
      style: { fontSize: 16 },
    });
    expect(run([slide], ["sticky-slide"])).toEqual([]);
  });

  it("flags two overlapping objects and reports both", () => {
    const issues = run([
      frame(),
      text("left", { content: "Left" }),
      text("right", { content: "Right" }),
    ]);
    expect(kinds(issues)).toEqual(["overlap"]);
    expect(issues[0]!.objectIds).toEqual(["left", "right"]);
    expect(issues[0]!.values).toEqual({ first: "Left", second: "Right" });
  });

  it("does not count the frame and its own child as an overlap", () => {
    expect(kinds(run([frame(), text("title")]))).toEqual([]);
  });

  it("ignores connectors, which are lines rather than boxes", () => {
    const line: Widget = {
      id: "line",
      type: "connector",
      parentId: "frame",
      x: 0,
      y: 0,
      width: 400,
      height: 100,
    };
    expect(run([frame(), text("title"), line])).toEqual([]);
  });

  it("flags an empty slide", () => {
    const issues = run([frame()]);
    expect(kinds(issues)).toEqual(["emptySlide"]);
    expect(issues[0]!.objectIds).toEqual(["frame"]);
    expect(issues[0]!.messageKey).toBe("deck.check.emptySlide");
  });

  it("flags a missing picture on the image-and-text layout", () => {
    const slide = frame({ name: "Картинка и текст" });
    const issues = run([slide, text("body", { x: 400, content: "Body" })]);
    expect(kinds(issues)).toEqual(["missingImage"]);
    expect(issues[0]!.objectIds).toEqual(["frame"]);
    expect(issues[0]!.messageKey).toBe("deck.check.missingImage");
  });

  it("passes the image-and-text layout once the picture is there", () => {
    const slide = frame({ name: "Картинка и текст" });
    const picture: Widget = {
      id: "picture",
      type: "image",
      parentId: "frame",
      x: -400,
      y: 0,
      width: 400,
      height: 300,
      fileId: "file-1",
      alt: "A picture",
    };
    expect(run([slide, picture, text("body", { x: 400, content: "Body" })])).toEqual([]);
  });

  it(`flags more than ${DECK_MAX_WORDS} words and allows exactly ${DECK_MAX_WORDS}`, () => {
    const atLimit = Array.from({ length: DECK_MAX_WORDS }, (_, index) => `w${index}`).join(" ");
    const overLimit = Array.from({ length: DECK_MAX_WORDS + 1 }, (_, index) => `w${index}`).join(" ");
    const body = (content: string) =>
      text("body", { width: 1800, height: 1000, content });

    expect(run([frame(), body(atLimit)])).toEqual([]);

    const issues = run([frame(), body(overLimit)]);
    expect(kinds(issues)).toEqual(["tooManyWords"]);
    expect(issues[0]!.values).toEqual({ count: DECK_MAX_WORDS + 1 });
  });

  it("reports each problem on its own slide with a one-based number", () => {
    const issues = run(
      [
        frame({ id: "frame", name: "First" }),
        frame({ id: "second", name: "Second", x: 2200 }),
        text("small", { parentId: "second", x: 2200, style: { fontSize: 16 } }),
      ],
      ["frame", "second"],
    );
    expect(issues.map((issue) => [issue.slideIndex, issue.kind])).toEqual([
      [1, "emptySlide"],
      [2, "fontTooSmall"],
    ]);
  });
});
