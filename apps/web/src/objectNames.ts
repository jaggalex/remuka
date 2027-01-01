import type { Widget } from "@remo/model";
import type { TranslationKey } from "./i18n";

const NAME_LIMIT = 60;
const END_LIMIT = 24;

/** `title` and `content` are already plain text: a formatted one is stored beside them (`plainTextOf`). */
function cut(value: string, limit: number): string {
  const line = Array.from(value.replace(/\s+/g, " ").trim());
  return line.length > limit ? `${line.slice(0, limit).join("")}…` : line.join("");
}

interface Words {
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  typeName: (type: string) => string;
  /** File names by file id; the server knows them, the board does not (ADR-249). */
  files?: ReadonlyMap<string, string>;
}

/** What a person gave the object: its name, its text, or its picture's description or file. */
function ownName(widget: Widget, files: Words["files"]): string {
  const given = [widget.name, widget.title, widget.content, widget.alt,
    widget.fileId ? files?.get(widget.fileId) : undefined];
  for (const value of given) {
    const text = cut(value ?? "", NAME_LIMIT);
    if (text) return text;
  }
  return "";
}

/**
 * How a list of the room's objects names each of them (ADR-375): never by an internal id.
 * Objects that would read the same are numbered in the order of the list.
 */
export function objectNames(widgets: readonly Widget[], words: Words): Map<string, string> {
  const { t, typeName, files } = words;
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const endName = (id: string | undefined): string => {
    const end = id ? byId.get(id) : undefined;
    return end ? cut(ownName(end, files) || typeName(end.type), END_LIMIT) : "";
  };
  const plain = (widget: Widget): string => {
    const own = ownName(widget, files);
    if (own) return own;
    if (widget.type === "connector") {
      const from = endName(widget.start?.item);
      const to = endName(widget.end?.item);
      if (from && to) return t("link.objectLine", { type: typeName("connector"), from, to });
    }
    if (widget.type === "frame" && widget.layout?.kind === "table") {
      return t("inspector.kindTable", { kind: typeName("frame") });
    }
    return typeName(widget.type);
  };

  const names = widgets.map((widget) => [widget.id, plain(widget)] as const);
  const total = new Map<string, number>();
  for (const [, name] of names) total.set(name, (total.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(names.map(([id, name]) => {
    if (total.get(name) === 1) return [id, name];
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return [id, t("link.objectNumber", { name, n })];
  }));
}
