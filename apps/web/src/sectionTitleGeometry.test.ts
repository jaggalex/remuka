import { describe, expect, it } from "vitest";
import { FRAME_LABEL, frameLabelFont } from "@remo/canvas";
import { titleControlWidth } from "./sectionTitleGeometry";

/**
 * The rename control covers the whole painted plate (T322), so the view badge that
 * follows it in the strip starts where the plate ends instead of on the name.
 */
describe("the section title control", () => {
  const fonts: string[] = [];
  const measure = (text: string, font: string) => {
    fonts.push(font);
    return text.length * 8;
  };

  it("is as wide as the painted plate, padding included", () => {
    const text = "Раздел";
    expect(titleControlWidth(text, 1, "Inter", measure)).toBe(text.length * 8 + FRAME_LABEL.pad * 2);
    // Wider than the bare text, which is what the button measured before.
    expect(titleControlWidth(text, 1, "Inter", measure)).toBeGreaterThan(text.length * 8);
  });

  it("follows the zoom, as the plate does on screen", () => {
    expect(titleControlWidth("Раздел", 2, "Inter", measure)).toBe(
      2 * titleControlWidth("Раздел", 1, "Inter", measure),
    );
  });

  it("measures in the plate's own font", () => {
    fonts.length = 0;
    titleControlWidth("Раздел", 1, "Inter", measure);
    expect(fonts).toEqual([frameLabelFont("Inter")]);
  });
});
