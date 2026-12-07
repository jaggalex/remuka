import { describe, expect, it } from "vitest";
import { BoardDocument, presentationSlides } from "@remo/doc";
import { buildSlide, DECK_LAYOUTS } from "@remo/deck";
import { createDeckSlide, sampleSlots } from "./createSlide";

describe("sample slots (ADR-337)", () => {
  it("builds every layout without exceeding its limits", () => {
    for (const layout of DECK_LAYOUTS) {
      const slots = sampleSlots(layout.id, "ru");
      expect(() =>
        buildSlide({ layout: layout.id, slots, format: "16:9", themeId: "paper" }),
      ).not.toThrow();
    }
  });

  it("leaves the image slot out until a file is chosen", () => {
    expect(sampleSlots("image_text", "ru").image).toBeUndefined();
  });
});

describe("createDeckSlide (ADR-337)", () => {
  it("creates a named frame, its text children and the order in one write", () => {
    const board = new BoardDocument();
    const { frameId } = createDeckSlide(board, {
      layout: "title_text",
      format: "16:9",
      themeId: "paper",
      lang: "ru",
    });

    const frame = board.readWidget(frameId);
    expect(frame).toMatchObject({
      type: "frame",
      parentId: null,
      width: 1920,
      height: 1080,
      name: "Заголовок и текст",
    });
    // A title would paint on the canvas; the label belongs in `name`.
    expect(frame?.title).toBeUndefined();

    expect(board.meta.get("deck_format")).toBe("16:9");
    expect(board.meta.get("deck_theme")).toBe("paper");
    expect(presentationSlides(board)).toEqual([frameId]);

    const snapshot = board.snapshot();
    const children = snapshot.widgets.filter((widget) => widget.parentId === frameId);
    expect(children.map((widget) => widget.name).sort()).toEqual(["body", "title"]);
    expect(children.every((widget) => widget.type === "text")).toBe(true);
    expect(children.find((widget) => widget.name === "title")?.content).toBe(
      "Заголовок слайда",
    );
    expect(children.find((widget) => widget.name === "body")?.content).toBe("Текст слайда");
  });

  it("creates surface plates as deck roles and uses the chosen 4:3 format", () => {
    const board = new BoardDocument();
    const { frameId } = createDeckSlide(board, {
      layout: "two_columns",
      format: "4:3",
      themeId: "graphite",
      lang: "ru",
    });

    const frame = board.readWidget(frameId);
    expect(frame).toMatchObject({ width: 1440, height: 1080 });
    expect(board.meta.get("deck_format")).toBe("4:3");
    expect(board.meta.get("deck_theme")).toBe("graphite");

    const children = board.snapshot().widgets.filter((widget) => widget.parentId === frameId);
    const plates = children.filter((widget) => widget.type === "shape");
    expect(plates).toHaveLength(2);
    expect(plates.every((plate) => plate.style?.fillColor === "deck-surface")).toBe(true);
    expect(plates.every((plate) => plate.shapeKind === "rectangle")).toBe(true);
  });

  it("skips the image child when no file is available", () => {
    const board = new BoardDocument();
    const { frameId } = createDeckSlide(board, {
      layout: "image_text",
      format: "16:9",
      themeId: "paper",
      lang: "ru",
    });
    const children = board.snapshot().widgets.filter((widget) => widget.parentId === frameId);
    expect(children.some((widget) => widget.type === "image")).toBe(false);
    expect(children.map((widget) => widget.name).sort()).toEqual(["body", "title"]);
  });

  it("writes a bullets slide as shared text", () => {
    const board = new BoardDocument();
    const { frameId } = createDeckSlide(board, {
      layout: "bullets",
      format: "16:9",
      themeId: "mint",
      lang: "ru",
    });
    const body = board
      .snapshot()
      .widgets.find((widget) => widget.parentId === frameId && widget.name === "bullets");
    expect(body?.content).toContain("Первый пункт");
    expect(body?.content).toContain("Второй пункт");
  });

  it("places the next slide to the right and appends it to the order", () => {
    const board = new BoardDocument();
    const first = createDeckSlide(board, {
      layout: "title",
      format: "16:9",
      themeId: "paper",
      lang: "ru",
    });
    const second = createDeckSlide(board, {
      layout: "blank",
      format: "16:9",
      themeId: "paper",
      lang: "ru",
    });

    const firstFrame = board.readWidget(first.frameId)!;
    const secondFrame = board.readWidget(second.frameId)!;
    expect(secondFrame.x).toBeGreaterThan(firstFrame.x + firstFrame.width / 2);
    expect(secondFrame.name).toBe("Пустой слайд");
    expect(board.readWidgets().filter((widget) => widget.parentId === second.frameId)).toHaveLength(
      0,
    );
    expect(presentationSlides(board)).toEqual([first.frameId, second.frameId]);
  });
});
