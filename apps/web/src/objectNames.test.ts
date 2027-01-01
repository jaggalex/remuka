import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { copyTitle } from "./copyTitle";
import { interpolate } from "./i18n";
import { ruChrome } from "./i18n/ru-chrome";
import { ruCore } from "./i18n/ru-core";
import { objectNames } from "./objectNames";

const w = (id: string, patch: Partial<Widget>) =>
  ({ id, type: "shape", parentId: null, x: 0, y: 0, width: 1, height: 1, ...patch }) as Widget;
const words = {
  t: ((key, vars) => interpolate(({ ...ruCore, ...ruChrome } as Record<string, string>)[key]!, vars)) as Parameters<typeof objectNames>[1]["t"],
  typeName: (type: string) => ({ shape: "Фигура", image: "Изображение", connector: "Связь" })[type] ?? type,
};

describe("objects in a list have names, never ids (ADR-375, UX-074)", () => {
  it("prefers what a person wrote, then the picture's file, then the kind", () => {
    const names = objectNames([
      w("a", { name: "Имя", content: "Текст" }),
      w("b", { content: "  две\n строки " }),
      w("c", { type: "image", fileId: "f" }),
      w("d", { type: "image", alt: "Схема" }),
      w("e", {}),
      w("f", { content: "я".repeat(200) }),
    ], { ...words, files: new Map([["f", "план.png"]]) });
    expect([...names.values()]).toEqual(["Имя", "две строки", "план.png", "Схема", "Фигура", `${"я".repeat(60)}…`]);
  });

  it("shows the text as it is written, angle brackets included", () => {
    const names = objectNames([w("a", { content: "если a < b и c > d то да" }), w("b", { title: "<b>" })], words);
    expect([...names.values()]).toEqual(["если a < b и c > d то да", "<b>"]);
  });

  it("numbers only the names that repeat and names a line by its ends", () => {
    const names = objectNames([
      w("s1", {}), w("s2", {}), w("n", { content: "Идея" }),
      w("c1", { type: "connector", start: { item: "n" }, end: { item: "s1" } }),
      w("c2", { type: "connector", start: { item: "gone" } }),
    ], words);
    expect([...names.values()]).toEqual(["Фигура · 1", "Фигура · 2", "Идея", "Связь: Идея → Фигура", "Связь"]);
  });
});

describe("the name of a copy (ADR-375, UX-121)", () => {
  const ru = words.t as Parameters<typeof copyTitle>[1];
  it("speaks the language of the interface and fits the server's limit", () => {
    expect(copyTitle("План", ru)).toBe("План (копия)");
    expect(copyTitle(" ", ru)).toBe("Без названия (копия)");
    const long = copyTitle("я".repeat(120), ru);
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith("… (копия)")).toBe(true);
  });
});
