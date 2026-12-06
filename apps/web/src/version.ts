/**
 * Names, stamps and links for room versions (ADR-333).
 *
 * A version has no title of its own until a person gives one, so the default name is the
 * moment it was saved. Everything here is pure: the dialog composes the strings, the test
 * pins the shape, and the same helpers serve the viewer and the origin label.
 */
import { roomLink } from "./identity";

export type VersionLang = "ru" | "en";

const LOCALE: Record<VersionLang, string> = { ru: "ru-RU", en: "en-GB" };

interface StampParts {
  day: string;
  month: string;
  hour: string;
  minute: string;
}

/**
 * The parts of «4 дек, 15:40».
 *
 * `formatToParts` rather than one formatted string because Russian abbreviates December as
 * «дек.» with a full stop, and the template has none. `hourCycle: "h23"` keeps midnight
 * «00:00» instead of the h24 «24:00» some ICU versions print.
 */
function stampParts(date: Date, lang: VersionLang): StampParts {
  const parts = new Intl.DateTimeFormat(LOCALE[lang], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type: "day" | "month" | "hour" | "minute") =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    day: read("day"),
    month: read("month").replace(/\.$/, ""),
    hour: read("hour"),
    minute: read("minute"),
  };
}

function stamp(date: Date, lang: VersionLang): string {
  const { day, month, hour, minute } = stampParts(date, lang);
  return `${day} ${month}, ${hour}:${minute}`;
}

/** «4 дек, 15:40» / “4 Dec, 15:40” — the prefilled name of a new version. */
export function defaultVersionName(date: Date = new Date(), lang: VersionLang): string {
  return stamp(date, lang);
}

/**
 * A saved version's moment in the list: «3 дек, 17:05».
 *
 * The server sends ISO; an unparseable value is shown as it arrived rather than as
 * «Invalid Date», because that is the only truthful thing to say about it.
 */
export function formatVersionStamp(iso: string, lang: VersionLang): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : stamp(date, lang);
}

/** The address of a read-only view; access is re-checked when the viewer opens it. */
export function versionLink(roomAddress: string, versionId: string): string {
  return `${roomLink(roomAddress)}?version=${encodeURIComponent(versionId)}`;
}

/** The caption under the room name on the viewer screen. */
export function versionHeading(name: string, lang: VersionLang): string {
  return lang === "ru" ? `версия: ${name} (просмотр)` : `version: ${name} (view only)`;
}
