/** The controls each surface knows how to render. Their order lives in menus.json. */
export const BAR_CONTROLS = {
  sticky_note: ["colour", "text.size", "text.bold", "text.checklist", "connect", "sticky.back", "sticky.visual", "more"],
  shape: ["colour", "shape.border", "shape.borderWidth", "shape.kind", "editText", "connect", "more"],
  text: ["text.colour", "text.size", "text.bold", "text.italic", "text.link", "connect", "more"],
  connector: ["line.routing", "line.width", "line.dash", "line.ends", "colour", "editText", "more"],
  image: ["image.description", "image.replace", "image.open", "more"],
  multi: ["selection.types", "shape.kind", "selection.align", "tidy", "selection.group", "colour", "more"],
  textEditor: ["text.bold", "text.italic", "text.strike", "text.bullet", "text.checklist", "text.link", "more"],
  stickerControls: ["colour", "text.size", "text.bold", "text.checklist", "connect", "sticky.peek", "more"],
  touchEntry: ["sticky.peek", "select.many", "more"],
  stickerSheet: ["section.back", "sticky.front", "sticky.back", "sticky.visual", "more"],
} as const;

export type BarContext = keyof typeof BAR_CONTROLS;
export type BarControlId = (typeof BAR_CONTROLS)[BarContext][number];
export const BAR_BUTTON_LIMIT = 7;
