import type { Widget } from "@remo/model";
import { describe, expect, it } from "vitest";
import { resolveDeckStyle, type DeckPaint } from "./deck";
import { groundOfWidget } from "./ground";
import { DEFAULT_PALETTE } from "./palette";
import { drawWidget } from "./render";

/** A 2D context that records fills and ignores the rest, as in `render.test.ts`. */
function fakeContext() {
  const fillStyles: string[] = [];
  const texts: string[] = [];
  const state: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "measureText") return () => ({ width: 10 });
      return (...args: unknown[]) => {
        if (key === "fillText" && typeof args[0] === "string") texts.push(args[0]);
      };
    },
    set(target, key, value) {
      if (key === "fillStyle" && typeof value === "string") fillStyles.push(value);
      target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fillStyles, texts };
}

const deck: DeckPaint = {
  paper: "#26241f",
  surface: "#35322c",
  accent: "#f2b94a",
  slideIds: new Set(["f1"]),
};

const frame: Widget = {
  id: "f1",
  type: "frame",
  parentId: null,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
};

const text: Widget = {
  id: "t1",
  type: "text",
  parentId: "f1",
  x: 0,
  y: 0,
  width: 800,
  height: 120,
  style: { color: "deck-accent", fontSize: 88 },
};

const plate: Widget = {
  id: "p1",
  type: "shape",
  parentId: "f1",
  x: 0,
  y: 0,
  width: 400,
  height: 200,
  style: { fillColor: "deck-surface" },
};

describe("deck render context (ADR-337)", () => {
  it("resolves the two role strings without mutating the widget", () => {
    const accent = resolveDeckStyle(text, deck);
    const accentPlate = resolveDeckStyle(
      { ...plate, style: { ...plate.style, fillColor: "deck-accent" } },
      deck,
    );
    expect(accentPlate.style?.fillColor).toBe(deck.accent);
    const surface = resolveDeckStyle(plate, deck);

    expect(accent.style?.color).toBe(deck.accent);
    expect(surface.style?.fillColor).toBe(deck.surface);
    expect(text.style?.color).toBe("deck-accent");
    expect(plate.style?.fillColor).toBe("deck-surface");
  });

  it("leaves an ordinary widget as the same object", () => {
    const plain: Widget = { id: "n1", type: "sticky_note", parentId: null, x: 0, y: 0, width: 100, height: 100 };
    expect(resolveDeckStyle(plain, deck)).toBe(plain);
  });

  it("makes a slide frame and its children lie on the deck paper", () => {
    const slideGround = groundOfWidget(frame, DEFAULT_PALETTE, { deck });
    const childGround = groundOfWidget(text, DEFAULT_PALETTE, { deck, resolve: (id) => (id === "f1" ? frame : undefined) });
    const ordinaryGround = groundOfWidget(frame, DEFAULT_PALETTE);

    expect(slideGround).toBe(deck.paper);
    expect(childGround).toBe(deck.paper);
    expect(ordinaryGround).not.toBe(deck.paper);
  });

  it("paints a slide frame with the deck paper", () => {
    const { ctx, fillStyles } = fakeContext();
    drawWidget(ctx, frame, 1, { deck });
    expect(fillStyles).toContain(deck.paper);
  });

  it("paints a child's accent with the resolved hex, not the role", () => {
    const { ctx, fillStyles } = fakeContext();
    drawWidget(ctx, resolveDeckStyle(text, deck), 1, { deck });
    expect(fillStyles).toContain(deck.accent);
  });
});

describe("live deck theme switch (ADR-337)", () => {
  it("repaints paper and accent when the theme context changes", () => {
    const other: DeckPaint = {
      ...deck,
      paper: "#fffdf8",
      surface: "#f3f1ec",
      accent: "#1a6ad8",
    };
    const first = fakeContext();
    const second = fakeContext();
    drawWidget(first.ctx, frame, 1, { deck });
    drawWidget(second.ctx, frame, 1, { deck: other });
    expect(first.fillStyles).toContain(deck.paper);
    expect(second.fillStyles).toContain(other.paper);

    const firstText = fakeContext();
    const secondText = fakeContext();
    drawWidget(firstText.ctx, resolveDeckStyle(text, deck), 1, { deck });
    drawWidget(secondText.ctx, resolveDeckStyle(text, other), 1, { deck: other });
    expect(firstText.fillStyles).toContain(deck.accent);
    expect(secondText.fillStyles).toContain(other.accent);
  });
});
