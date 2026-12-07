import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "@remo/canvas";
import {
  BoardDocument,
  presentationSlides,
  presentationSteps,
  setWidgetText,
} from "@remo/doc";
import type { Widget } from "@remo/model";
import { buildPdfFromJpeg, buildPdfFromJpegPages } from "../exportPdf";
import { DEFAULT_SETTINGS } from "../settings";
import {
  deckPagePixels,
  deckPageSize,
  deckQuizCards,
  planDeckPages,
  renderDeckPage,
} from "./deckExport";

function widget(
  id: string,
  type: Widget["type"],
  overrides: Partial<Widget> = {},
): Widget {
  return {
    id,
    type,
    parentId: null,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    ...overrides,
  };
}

/** A document whose deck order is exactly `order` (ADR-165: configured once set). */
function boardInOrder(widgets: Widget[], order: string[]): BoardDocument {
  const board = new BoardDocument();
  for (const item of widgets) board.widgets.set(item.id, item);
  board.presentation.push(order);
  board.meta.set("presentation_configured", "1");
  return board;
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

interface Captures {
  draws: unknown[][];
  fillRects: number[][];
  fillStyles: string[];
}

/** A canvas stub: the painters need methods, not pixels, to prove a page's geometry. */
function fakeCanvas(captures: Captures): HTMLCanvasElement {
  const state: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key === "drawImage") return (...args: unknown[]) => captures.draws.push(args);
      if (key === "fillRect") return (...args: number[]) => captures.fillRects.push(args);
      if (key === "measureText") return () => ({ width: 10 });
      if (key in target) return target[key];
      return () => undefined;
    },
    set(target, key, value) {
      target[key] = value;
      if (key === "fillStyle" && typeof value === "string") captures.fillStyles.push(value);
      return true;
    },
  });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

describe("deck page geometry (ADR-337, BUILD-BRIEF §11)", () => {
  it("uses the deck format halved for the page and the format itself for the raster", () => {
    expect(deckPageSize("16:9")).toEqual({ width: 960, height: 540 });
    expect(deckPageSize("4:3")).toEqual({ width: 720, height: 540 });
    expect(deckPagePixels("16:9")).toEqual({ width: 1920, height: 1080 });
    expect(deckPagePixels("4:3")).toEqual({ width: 1440, height: 1080 });
  });

  it("renders one page per slide in deck order, not one per table cell or quiz card", () => {
    const first = widget("slide-b", "frame", { width: 1920, height: 1080 });
    const second = widget("slide-a", "frame", { width: 1440, height: 1080 });
    const notASlide = widget("loose", "sticky_note");
    // A table with two filled cells is two show steps but one handout page.
    const table = widget("table", "frame", {
      width: 1920,
      height: 1080,
      layout: {
        kind: "table",
        columns: [
          { id: "c1", title: "A", size: "wide" },
          { id: "c2", title: "B", size: "wide" },
        ],
        rows: [{ id: "r1", title: "R" }],
      },
    });
    const cellA = widget("cell-a", "sticky_note", {
      parentId: "table",
      cell: { rowId: "r1", columnId: "c1" },
    });
    const cellB = widget("cell-b", "sticky_note", {
      parentId: "table",
      cell: { rowId: "r1", columnId: "c2" },
    });
    // A quiz with two cards is two reveal steps but one handout page.
    const quiz = widget("quiz", "frame", { width: 1920, height: 1080 });
    const cardA = widget("card-a", "sticky_note", { parentId: "quiz", x: -200 });
    const cardB = widget("card-b", "sticky_note", { parentId: "quiz", x: 200 });
    const board = boardInOrder(
      [first, second, notASlide, table, cellA, cellB, quiz, cardA, cardB],
      ["slide-b", "table", "quiz", "slide-a"],
    );
    setWidgetText(board, "card-a", "Question A", { side: "back" });
    setWidgetText(board, "card-b", "Question B", { side: "back" });
    expect(presentationSlides(board)).toEqual(["slide-b", "table", "quiz", "slide-a"]);

    const plans = planDeckPages(board, board.snapshot().widgets, {});
    expect(plans.map((plan) => plan.slideId)).toEqual(["slide-b", "table", "quiz", "slide-a"]);
    expect(plans).toHaveLength(4);
    // Table cells and quiz cards are steps of the show, not pages of the handout.
    expect(presentationSteps(board).length).toBeGreaterThan(plans.length);
    expect(plans.find((plan) => plan.slideId === "quiz")!.quizCards.size).toBe(2);
  });

  it("fills an on-format frame's page exactly, without the export padding", () => {
    const slide = widget("slide", "frame", { width: 1920, height: 1080 });
    const board = boardInOrder([slide], ["slide"]);
    const [plan] = planDeckPages(board, board.snapshot().widgets, {});
    expect(plan!.box).toEqual({ x: -960, y: -540, width: 1920, height: 1080 });
  });

  it("keeps a table's whole grid, even when it is wider than the frame", () => {
    const table = widget("table", "frame", {
      x: 0,
      y: 0,
      width: 200,
      height: 150,
      layout: {
        kind: "table",
        columns: [
          { id: "c1", title: "A", size: "wide" },
          { id: "c2", title: "B", size: "wide" },
        ],
        rows: [{ id: "r1", title: "R" }],
      },
    });
    const board = boardInOrder([table], ["table"]);
    const [plan] = planDeckPages(board, board.snapshot().widgets, {});
    // The frame is 200 wide; two wide columns plus their headers are far wider.
    expect(plan!.box.width).toBeGreaterThan(800);
    expect(plan!.box.width).toBeGreaterThan(table.width);
  });

  it("centres a non-frame slide on its paper with the usual export margin", () => {
    const slide = widget("note", "sticky_note", { width: 160, height: 180 });
    const board = boardInOrder([slide], ["note"]);
    const [plan] = planDeckPages(board, board.snapshot().widgets, {});
    expect(plan!.box.width).toBe(160 + 48);
    expect(plan!.box.height).toBe(180 + 48);
    expect(plan!.box.x + plan!.box.width / 2).toBe(0);
  });

  it("paints a 4:3 slide centred on a 16:9 page without stretching it", () => {
    const slide = widget("slide", "frame", { width: 1440, height: 1080 });
    const board = boardInOrder([slide], ["slide"]);
    const widgets = board.snapshot().widgets;
    const [plan] = planDeckPages(board, widgets, {});
    const picture = { draws: [], fillRects: [], fillStyles: [] } satisfies Captures;
    const page = { draws: [], fillRects: [], fillStyles: [] } satisfies Captures;
    const canvases = [fakeCanvas(picture), fakeCanvas(page)];
    let created = 0;
    const host = globalThis as unknown as { document?: unknown };
    const original = host.document;
    host.document = { createElement: () => canvases[created++]! };
    try {
      const rendered = renderDeckPage({
        widgets,
        kanbanStates: {},
        plan: plan!,
        format: "16:9",
        settings: DEFAULT_SETTINGS,
        theme: DEFAULT_THEME,
      });
      expect(rendered).not.toBeNull();
      expect({ width: rendered!.width, height: rendered!.height }).toEqual({
        width: 1920,
        height: 1080,
      });
      // The page is paper to its square edges.
      expect(page.fillRects[0]).toEqual([0, 0, 1920, 1080]);
      expect(page.fillStyles).toContain(DEFAULT_THEME.palette.paper);
      // 1440 × 1080 is contained at half size and centred: 240 pt of paper each side.
      const [, dx, dy, drawnWidth, drawnHeight] = page.draws[0]! as unknown as number[];
      expect({ dx, dy, drawnWidth, drawnHeight }).toEqual({
        dx: 240,
        dy: 0,
        drawnWidth: 1440,
        drawnHeight: 1080,
      });
    } finally {
      host.document = original;
    }
  });
});

describe("quiz handout (ADR-337, ADR-326 §3)", () => {
  it("marks every two-sided quiz card front, and only those", () => {
    const frame = widget("quiz", "frame", { width: 1920, height: 1080 });
    const questionA = widget("a", "sticky_note", { parentId: "quiz", x: -200 });
    const questionB = widget("b", "sticky_note", { parentId: "quiz", x: 200 });
    const oneSided = widget("one", "sticky_note", { parentId: "quiz", x: 0, y: 300 });
    const board = boardInOrder([frame, questionA, questionB, oneSided], ["quiz"]);
    setWidgetText(board, "a", "Question A", { side: "back" });
    setWidgetText(board, "b", "Question B", { side: "back" });

    const cards = deckQuizCards(board, board.readWidget("quiz")!);
    expect([...cards].sort()).toEqual(["a", "b"]);
    expect(cards.has("one")).toBe(false);
  });

  it("has no quiz cards on a non-frame slide", () => {
    const board = new BoardDocument();
    const note = widget("note", "sticky_note");
    board.widgets.set(note.id, note);
    setWidgetText(board, "note", "Answer", { side: "back" });
    expect(deckQuizCards(board, board.readWidget("note")!).size).toBe(0);
  });
});

describe("multi-page PDF (ADR-337)", () => {
  it("writes one page per image with the explicit page size", async () => {
    const pdf = buildPdfFromJpegPages(
      [
        { jpeg: JPEG, width: 1920, height: 1080, pageWidth: 960, pageHeight: 540 },
        { jpeg: JPEG, width: 1440, height: 1080, pageWidth: 720, pageHeight: 540 },
      ],
      "Remuka",
    );
    expect(pdf.type).toBe("application/pdf");
    const text = await pdf.text();
    expect(text).toContain("/Count 2");
    expect(text).toContain("/Kids [3 0 R 6 0 R]");
    expect(text.match(/\/Type \/Page /g)).toHaveLength(2);
    expect(text.match(/\/Filter \/DCTDecode/g)).toHaveLength(2);
    expect(text).toContain("/MediaBox [0 0 960.00 540.00]");
    expect(text).toContain("/MediaBox [0 0 720.00 540.00]");
  });

  it("keeps the xref pointing at every object", async () => {
    const pdf = buildPdfFromJpegPages(
      [
        { jpeg: JPEG, width: 1920, height: 1080, pageWidth: 960, pageHeight: 540 },
        { jpeg: JPEG, width: 1440, height: 1080, pageWidth: 720, pageHeight: 540 },
      ],
      "Remuka",
    );
    const text = await pdf.text();
    const start = Number(text.slice(text.lastIndexOf("startxref") + 9).trim().split("\n")[0]);
    expect(text.slice(start, start + 4)).toBe("xref");
    const lines = text.slice(start).split("\n");
    // "xref", "0 10", then the ten entries: one free object and nine real ones.
    expect(lines[1]).toBe("0 10");
    for (let number = 1; number <= 9; number += 1) {
      // Entry 0 is the free head, so object N's offset is line N + 2.
      const offset = Number(lines[number + 2]!.slice(0, 10));
      expect(text.slice(offset, offset + `${number} 0 obj`.length)).toBe(`${number} 0 obj`);
    }
  });

  it("keeps the one-page board PDF unchanged", async () => {
    const text = await buildPdfFromJpeg(JPEG, 400, 200).text();
    expect(text).toContain("/Count 1");
    expect(text).toContain("/MediaBox [0 0 200.00 100.00]");
  });
});
