import { describe, expect, it } from "vitest";
import type { TextDeltaOp, Widget } from "@remo/model";
import { BoardDocument, createWidget, setWidgetDelta } from "./board";
import { mapTextOffsets, rebaseDelta, sameDelta } from "./textMerge";

/** `два[b]` in a compact form: the marks of one run as letters. */
const run = (insert: string, marks = ""): TextDeltaOp => ({
  insert,
  ...(marks
    ? {
        attributes: {
          ...(marks.includes("b") ? { bold: true } : {}),
          ...(marks.includes("i") ? { italic: true } : {}),
        },
      }
    : {}),
});
const line = (block: "h1" | "bullet" | "check", rest = {}): TextDeltaOp => ({
  insert: "\n",
  attributes: { block, ...rest },
});

const BASE = [run("Один два три")];
const BOLD = [run("Один "), run("два", "b"), run(" три")];

describe("rebaseDelta", () => {
  it("returns the local text when nobody else changed it", () => {
    expect(rebaseDelta(BASE, [run("Один два")], BASE)).toEqual([run("Один два")]);
  });

  it("keeps a mark set by somebody else while typing", () => {
    expect(rebaseDelta(BASE, [run("Один два три четыре")], BOLD)).toEqual([
      run("Один "), run("два", "b"), run(" три четыре"),
    ]);
  });

  it("adds up marks two people set on the same word", () => {
    const italic = [run("Один "), run("два", "i"), run(" три")];
    expect(rebaseDelta(BASE, italic, BOLD)).toEqual([run("Один "), run("два", "bi"), run(" три")]);
  });

  it("takes off only the mark the person took off", () => {
    const both = [run("Один "), run("два", "bi"), run(" три")];
    expect(rebaseDelta(BOLD, BASE, both)).toEqual([run("Один "), run("два", "i"), run(" три")]);
  });

  it("merges typing and deleting in different places", () => {
    const current = [run("Ноль. Один два три!")];
    expect(rebaseDelta(BASE, [run("Один три")], current)).toEqual([run("Ноль. Один три!")]);
  });

  it("finds several remote changes, not one span over all of them", () => {
    const current = [run("(Один) два (три)")];
    expect(rebaseDelta(BASE, [run("Один и два три")], current)).toEqual([run("(Один) и два (три)")]);
  });

  it("does not bring back what somebody else deleted", () => {
    expect(rebaseDelta(BASE, [run("Один два три!")], [run("Один")])).toEqual([run("Один!")]);
  });

  it("treats a line format as one value and keeps a remote one", () => {
    const base = [run("a\nb")];
    const current = [run("a"), line("h1"), run("b")];
    expect(rebaseDelta(base, [run("a\nbc")], current)).toEqual([run("a"), line("h1"), run("bc")]);
    expect(rebaseDelta(current, [run("a"), line("bullet", { indent: 1 }), run("b")], [
      run("a"), line("check", { checked: true }), run("b"),
    ])).toEqual([run("a"), line("bullet", { indent: 1 }), run("b")]);
  });

  it("does not split an emoji", () => {
    expect(rebaseDelta([run("😀 a")], [run("😀 ab")], [run("😀", "b"), run(" a")])).toEqual([
      run("😀", "b"), run(" ab"),
    ]);
  });

  it("tells which of two equal letters is the typed one by its marks", () => {
    const base = [run("al"), run("l", "b")];
    expect(rebaseDelta(base, [run("al"), run("ll", "b")], [run("!al"), run("l", "b")])).toEqual([
      run("!al"), run("ll", "b"),
    ]);
  });
});

describe("mapTextOffsets", () => {
  it("keeps a caret after its letter and in UTF-16 units", () => {
    expect(mapTextOffsets([run("ab")], [run("😀ab")], [0, 1, 2])).toEqual([0, 3, 4]);
  });

  it("falls back to the nearest letter that is still there", () => {
    expect(mapTextOffsets([run("abcd")], [run("ad")], [3, 4])).toEqual([1, 2]);
  });

  it("does not move when only marks changed", () => {
    expect(mapTextOffsets(BASE, BOLD, [5, 8, 12])).toEqual([5, 8, 12]);
  });
});

describe("changes far apart in a long text", () => {
  const filler = Array.from({ length: 400 }, (_, index) => `слово${index} `).join("");
  const base = [run(`начало ${filler}середина ${filler}конец`)];
  const others = [run(`НАЧАЛО! ${filler}середина ${filler}КОНЕЦ!`)];

  it("keeps the person's own deletion and mark between them", () => {
    const deleted = [run(`начало ${filler}${filler}конец`)];
    expect(rebaseDelta(base, deleted, others)).toEqual([run(`НАЧАЛО! ${filler}${filler}КОНЕЦ!`)]);

    const marked = [run(`начало ${filler}`), run("середина", "b"), run(` ${filler}конец`)];
    expect(rebaseDelta(base, marked, others)).toEqual([
      run(`НАЧАЛО! ${filler}`), run("середина", "b"), run(` ${filler}КОНЕЦ!`),
    ]);
  });

  it("keeps the caret on its letter", () => {
    const offset = `начало ${filler}сере`.length;
    expect(mapTextOffsets(base, others, [offset])).toEqual([offset + 1]);
  });
});

describe("setWidgetDelta with a base", () => {
  const board = () => {
    const document = new BoardDocument();
    createWidget(document, {
      id: "n", type: "sticky_note", parentId: null, x: 0, y: 0, width: 200, height: 200,
    } as Widget);
    setWidgetDelta(document, "n", BASE);
    return document;
  };

  it("writes the caller's change and leaves the other one (UX-163)", () => {
    const document = board();
    setWidgetDelta(document, "n", BOLD);
    setWidgetDelta(document, "n", [run("Один два три четыре")], { base: BASE });
    expect(document.deltaOf("n")).toEqual([run("Один "), run("два", "b"), run(" три четыре")]);
  });

  it("still replaces the whole text without a base", () => {
    const document = board();
    setWidgetDelta(document, "n", BOLD);
    setWidgetDelta(document, "n", BASE);
    expect(sameDelta(document.deltaOf("n"), BASE)).toBe(true);
  });
});
