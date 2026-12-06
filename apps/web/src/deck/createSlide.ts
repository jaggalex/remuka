import {
  buildSlide,
  DECK_FORMATS,
  nextSlidePosition,
  type DeckFormatId,
  type DeckLayoutId,
  type DeckSlideSlots,
  type DeckThemeId,
} from "@remo/deck";
import {
  addPresentationSlide,
  createWidget,
  parseMarkdown,
  setWidgetDelta,
  setWidgetText,
  type BoardDocument,
} from "@remo/doc";
import { newId } from "@remo/model";
import type { Lang } from "../i18n";
import { enDeck } from "../i18n/en-deck";
import { ruDeck } from "../i18n/ru-deck";

/**
 * Create one slide as ordinary objects (ADR-337).
 *
 * The layout table, the boxes and the limits are `@remo/deck` data; this module only
 * turns a plan into widgets. A frame is named by its layout, never titled: a `title`
 * paints a label on the canvas, a `name` is the label the deck list reads. Text keeps
 * its Markdown formatting through the ordinary delta path, and the paper, surface and
 * accent stay roles resolved from `meta.deck_theme` at paint time.
 */

function wording(lang: Lang) {
  return lang === "ru" ? ruDeck : enDeck;
}

/** Short placeholders, so a new slide is a visible shape rather than an empty box. */
export function sampleSlots(layout: DeckLayoutId, lang: Lang): DeckSlideSlots {
  const w = wording(lang);
  switch (layout) {
    case "title":
      return { title: w["deck.sample.title"], subtitle: w["deck.sample.subtitle"] };
    case "section":
      return { number: "01", title: w["deck.sample.section"] };
    case "title_text":
      return { title: w["deck.sample.title"], body: w["deck.sample.body"] };
    case "bullets":
      return {
        title: w["deck.sample.list"],
        bullets: [w["deck.sample.bullet1"], w["deck.sample.bullet2"]],
      };
    case "two_columns":
      return {
        title: w["deck.sample.columns"],
        leftHeading: w["deck.sample.leftHeading"],
        left: w["deck.sample.left"],
        rightHeading: w["deck.sample.rightHeading"],
        right: w["deck.sample.right"],
      };
    case "image_text":
      // No file is chosen yet, so the image slot is skipped rather than faked.
      return { title: w["deck.sample.image"], body: w["deck.sample.imageBody"] };
    case "big_number":
      return {
        value: w["deck.sample.value"],
        label: w["deck.sample.label"],
        note: w["deck.sample.note"],
      };
    case "quote":
      return { quote: w["deck.sample.quote"], author: w["deck.sample.author"] };
  }
}

export interface CreateDeckSlideInput {
  layout: DeckLayoutId | "blank";
  format: DeckFormatId;
  themeId: DeckThemeId;
  lang: Lang;
  /** Overrides the placeholders; used by tests and by a future agent path. */
  slots?: DeckSlideSlots;
}

export interface CreatedDeckSlide {
  frameId: string;
}

/**
 * Create the frame, its children and its place in the deck order.
 *
 * The whole write is one transaction, so one undo removes the slide and its order entry
 * together. `nextSlidePosition` places the new frame to the right of every existing
 * frame; the deck grows to the right (ADR-337).
 */
export function createDeckSlide(
  board: BoardDocument,
  input: CreateDeckSlideInput,
): CreatedDeckSlide {
  const spec = DECK_FORMATS[input.format];
  const frames = board
    .readWidgets()
    .filter((widget) => widget.type === "frame")
    .map((frame) => ({
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
    }));
  const origin = nextSlidePosition({ frames, width: spec.width, height: spec.height });
  const slide =
    input.layout === "blank"
      ? null
      : buildSlide({
          layout: input.layout,
          slots: input.slots ?? sampleSlots(input.layout, input.lang),
          format: input.format,
          themeId: input.themeId,
          origin,
        });

  const frameId = newId("frame");
  const frameName = slide ? slide.name[input.lang] : wording(input.lang)["deck.blank"];

  board.transact(() => {
    // A deck needs a paper before the painter can resolve the roles. Creating the first
    // slide is the moment the room becomes a deck, so the defaults are written here
    // rather than on opening the panel.
    if (!board.meta.get("deck_theme")) board.meta.set("deck_theme", input.themeId);
    if (!board.meta.get("deck_format")) board.meta.set("deck_format", input.format);

    createWidget(board, {
      id: frameId,
      type: "frame",
      parentId: null,
      x: slide ? slide.frame.x : origin.x,
      y: slide ? slide.frame.y : origin.y,
      width: spec.width,
      height: spec.height,
      // `name` is the list label; a frame `title` would paint on the canvas.
      name: frameName,
    });

    for (const child of slide?.children ?? []) {
      if (child.type === "image" && !child.fileId) continue;
      const style = {
        ...(child.style.fontSize !== undefined ? { fontSize: child.style.fontSize } : {}),
        ...(child.style.color !== undefined ? { color: child.style.color } : {}),
        ...(child.style.fillColor !== undefined ? { fillColor: child.style.fillColor } : {}),
        ...(child.style.textAlign !== undefined ? { textAlign: child.style.textAlign } : {}),
        ...(child.style.textVAlign !== undefined ? { textVAlign: child.style.textVAlign } : {}),
        // A surface plate is a fill without an outline; "transparent" strokes nothing.
        ...(child.type === "shape" ? { strokeColor: "transparent" } : {}),
      };
      const id = newId(
        child.type === "shape" ? "shape" : child.type === "image" ? "image" : "text",
      );
      createWidget(board, {
        id,
        type: child.type,
        parentId: frameId,
        x: child.x,
        y: child.y,
        width: child.width,
        height: child.height,
        name: child.slot,
        ...(child.type === "shape" ? { shapeKind: "rectangle" as const } : {}),
        ...(child.type === "image" && child.fileId
          ? { fileId: child.fileId, alt: child.alt ?? "" }
          : {}),
        ...(Object.keys(style).length ? { style } : {}),
      });
      if (child.type === "text") {
        if (child.markdown !== undefined) {
          setWidgetDelta(board, id, parseMarkdown(child.markdown));
        } else {
          setWidgetText(board, id, child.content ?? "");
        }
      }
    }

    addPresentationSlide(board, frameId);
  });

  return { frameId };
}
