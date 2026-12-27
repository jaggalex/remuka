import { describe, expect, it } from "vitest";
import type { Widget } from "@remo/model";
import { copyNotice, cutNotice } from "./copyNotice";
import { enWork } from "./i18n/en-work";
import { ruWork } from "./i18n/ru-work";

const make = (id: string, type: Widget["type"], more: Partial<Widget> = {}): Widget =>
  ({ id, type, parentId: null, x: 0, y: 0, width: 10, height: 10, ...more }) as Widget;
const lines = (n: number) => Array.from({ length: n }, (_, at) => make(`l${at}`, "connector"));
const timer = make("t", "timer");
const words = (lang: "en" | "ru") => {
  const table = (lang === "ru" ? ruWork : enWork) as Record<string, string>;
  return { lang, t: (key: string) => table[key]! };
};

describe("what a copy and a cut say about the rest (ADR-373)", () => {
  it("counts the deleted lines in the right form", () => {
    const said = (lang: "en" | "ru", n: number) => cutNotice({ stayed: [], lost: lines(n) }, words(lang));
    expect(said("ru", 1)).toMatch(/^1 связь удалена и не попала в буфер.*⌘Z$/);
    expect(said("ru", 3)).toMatch(/^3 связи удалены и не попали/);
    expect(said("ru", 5)).toMatch(/^5 связей удалено/);
    expect(said("ru", 21)).toMatch(/^21 связь удалена/);
    expect(said("en", 1)).toMatch(/^1 connector is deleted/);
    expect(said("en", 2)).toMatch(/^2 connectors are deleted/);
    expect(cutNotice({ stayed: [], lost: [] }, words("ru"))).toBeNull();
  });

  it("keeps every reason when there are several", () => {
    const [kept, gone] = lines(2);
    const text = cutNotice({ stayed: [timer, kept!], lost: [gone!] }, words("ru"))!;
    expect(text).toContain("Таймер остался на месте: он в комнате один. 1 связь осталась");
    expect(text).toContain("1 связь удалена");
    expect(copyNotice([timer, kept!], [timer, kept!], ["t", "l0"], words("en"))).toBe(
      "The timer is not copied: a room has one. 1 connector is not copied: it is copied only with both of its objects",
    );
  });

  it("is silent about a line nobody selected, and names one selected through its group", () => {
    const inside = make("l0", "connector", { parentId: "f" });
    expect(copyNotice([inside], [inside, make("f", "frame")], ["f"], words("ru"))).toBeNull();
    const grouped = make("l0", "connector", { groupId: "g" });
    const note = make("n", "sticky_note", { groupId: "g" });
    expect(copyNotice([grouped], [grouped, note], ["n"], words("ru"))).toMatch(/^1 связь не скопирована/);
  });
});
