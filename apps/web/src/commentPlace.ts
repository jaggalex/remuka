import type { Widget } from "@remo/model";
import type { CommentAnchor } from "./commentsApi";
import type { TranslationKey } from "./i18n";

/**
 * What a discussion belongs to, as a phrase: «к фрейму «Раздел»», "on the frame “Section”"
 * (ADR-377 §3).
 *
 * The panel, the pin, the composer, the placement hint and the exported legend call this, so one place cannot
 * read differently in two of them. An object without words of its own is named by its kind
 * and never by an id.
 */
type Kind = Widget["type"] | "table";

const PLACE: Record<Kind, TranslationKey> = {
  sticky_note: "comments.at.sticky",
  text: "comments.at.text",
  card: "comments.at.card",
  kanban: "comments.at.kanban",
  frame: "comments.at.frame",
  table: "comments.at.table",
  shape: "comments.at.shape",
  image: "comments.at.image",
  connector: "comments.at.connector",
  stamp: "comments.at.stamp",
  timer: "comments.at.timer",
  group: "comments.at.group",
  unsupported: "comments.at.object",
};

const MAX_NAME = 60;

function kindOf(widget: Widget): Kind {
  const table = widget.type === "frame" && widget.layout?.kind === "table" && widget.layout.active !== false;
  return table ? "table" : widget.type;
}

/** The first words an object has: its title, its text, then the name given to it. */
function nameOf(widget: Widget): string {
  for (const raw of [widget.title, widget.content, widget.name]) {
    const text = (raw ?? "").replace(/\s+/g, " ").trim();
    if (text) return text.length > MAX_NAME ? `${text.slice(0, MAX_NAME).trimEnd()}…` : text;
  }
  return "";
}

export function commentPlace(
  anchor: CommentAnchor,
  widgets: readonly Widget[],
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  if (anchor.kind === "point") return t("comments.at.point");
  const widget = widgets.find((entry) => entry.id === anchor.widgetId);
  if (!widget) return t("comments.at.deleted");
  const place = t(PLACE[kindOf(widget)] ?? "comments.at.object");
  const name = nameOf(widget);
  return name ? t("comments.at.named", { place, name }) : place;
}
