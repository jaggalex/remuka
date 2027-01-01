import { describe, expect, it } from "vitest";
import { WIDGET_KINDS, type Widget, type WidgetType } from "@remo/model";
import { commentPlace } from "./commentPlace";
import { enWork } from "./i18n/en-work";
import { ruWork } from "./i18n/ru-work";

const words = (table: Record<string, string>) => (key: string, vars: Record<string, string | number> = {}) =>
  Object.entries(vars).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), table[key] ?? `?${key}`);
const ru = words(ruWork);
const en = words(enWork);

const widget = (type: WidgetType, over: Partial<Widget> = {}): Widget =>
  ({ id: "w_1a2b3c4d5e6f", type, parentId: null, x: 0, y: 0, width: 10, height: 10, ...over });
const on = (w: Widget, t = ru) => commentPlace({ kind: "widget", widgetId: w.id }, [w], t);

describe("what a discussion is attached to (UX-115)", () => {
  it("names the kind of the object, not a sticky note for everything", () => {
    expect(on(widget("sticky_note", { content: "Идея" }))).toBe("к стикеру «Идея»");
    expect(on(widget("frame", { title: "Раздел" }))).toBe("к фрейму «Раздел»");
    expect(on(widget("shape", { content: "Шаг" }))).toBe("к фигуре «Шаг»");
    expect(on(widget("frame", { title: "Section" }), en)).toBe("on the frame “Section”");
  });

  it("speaks about a point and about a deleted object", () => {
    expect(commentPlace({ kind: "point", x: 1, y: 2 }, [], ru)).toBe("к точке на холсте");
    expect(commentPlace({ kind: "widget", widgetId: "gone" }, [], ru)).toBe("к удалённому объекту");
    expect(commentPlace({ kind: "point", x: 1, y: 2 }, [], en)).toBe("on a point on the canvas");
    expect(commentPlace({ kind: "widget", widgetId: "gone" }, [], en)).toBe("on a deleted object");
  });

  it("has a phrase for every kind in both languages and never shows an id", () => {
    for (const type of Object.keys(WIDGET_KINDS) as WidgetType[]) {
      expect(on(widget(type))).toMatch(/^к [а-яё]+$/);
      expect(on(widget(type), en)).toMatch(/^on the [a-z ]+$/);
    }
  });

  it("tells a table from a frame and shortens a long text to one line", () => {
    const layout = { kind: "table", rows: [], columns: [] } as unknown as Widget["layout"];
    expect(on(widget("frame", { title: "План", layout }))).toBe("к таблице «План»");
    expect(on(widget("sticky_note", { content: `Раз\n${"а".repeat(80)}` }))).toBe(`к стикеру «Раз ${"а".repeat(56)}…»`);
  });
});
