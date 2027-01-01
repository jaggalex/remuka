import { roomAddressFromUrl, roomLink } from "./identity";

/**
 * The room a screen outside the room leads back to (ADR-375).
 *
 * This tab's room is in `sessionStorage`. A new tab gets it through a random id in the
 * link: the address itself never goes into a help URL, because people share those and a
 * room with a public link opens by its address alone. The id means nothing elsewhere.
 */
const TAB_KEY = "remo.room.return";
const HANDOFF_KEY = "remo.room.handoff";
const PARAM = "from";
/** A record lives until its tab opens; only a link that was never opened leaves one. */
const HANDOFF_LIMIT = 5;

/** The address alphabet of `apps/sync/room-address.mjs`: a stored value is not trusted. */
const ADDRESS = /^[a-z0-9-]{1,64}$/;
const valid = (value: unknown): value is string => typeof value === "string" && ADDRESS.test(value);

interface Handoff {
  id: string;
  room: string;
}

function readHandoffs(): Handoff[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(HANDOFF_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return (parsed as Array<Partial<Handoff> | null>).filter(
      (entry): entry is Handoff => typeof entry?.id === "string" && valid(entry.room),
    );
  } catch {
    return [];
  }
}

/** The way out of a room remembers it for the tab; the home forgets it. */
export function rememberRoomForTab(room: string | null): void {
  try {
    if (valid(room)) window.sessionStorage.setItem(TAB_KEY, room);
    else window.sessionStorage.removeItem(TAB_KEY);
  } catch {
    // Without storage the way back is the home.
  }
}

/** In another room the remembered one is out of date; the tab then leads to no room. */
export function leaveOtherRoom(room: string): void {
  const remembered = roomOfTab();
  if (remembered && remembered !== room) rememberRoomForTab(null);
}

/** The end of a session leaves no trace of the person's rooms (ADR-375). */
export function forgetRooms(): void {
  rememberRoomForTab(null);
  writeHandoffs([]);
}

export function roomOfTab(): string | null {
  try {
    const room = window.sessionStorage.getItem(TAB_KEY);
    return valid(room) ? room : null;
  } catch {
    return null;
  }
}

/** Always this site: the address is checked and `roomLink` builds the path. */
export function roomReturnHref(room: string | null): string {
  return room ? roomLink(room) : "/";
}

function writeHandoffs(entries: Handoff[]): void {
  try {
    if (entries.length) window.localStorage.setItem(HANDOFF_KEY, JSON.stringify(entries));
    else window.localStorage.removeItem(HANDOFF_KEY);
  } catch {
    // The help still opens; its way back is the home.
  }
}

export interface HelpTarget {
  href: string;
  target?: "_blank";
  rel?: string;
  /**
   * Call when the person opens the link in any way. It records the room under a fresh id,
   * so two tabs opened at once both find theirs, and returns the address to open.
   */
  handOff?: () => string;
}

/** A help path as this screen opens it: beside the room, or in the same tab elsewhere. */
export function helpTarget(path: string): HelpTarget {
  if (!valid(roomAddressFromUrl())) return { href: path };
  return {
    href: path,
    target: "_blank",
    rel: "noopener noreferrer",
    handOff: () => {
      const room = roomAddressFromUrl();
      if (!valid(room)) return path;
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      writeHandoffs([{ id, room }, ...readHandoffs()].slice(0, HANDOFF_LIMIT));
      return `${path}?${PARAM}=${id}`;
    },
  };
}

export function openHelp(path: string): void {
  const { href, target, handOff } = helpTarget(path);
  if (target) window.open(handOff?.() ?? href, target, "noopener,noreferrer");
  else window.location.assign(href);
}

/** The help tab takes its room once: the record goes, and so does the id people would copy. */
export function takeRoomHandoff(): string | null {
  const url = new URL(window.location.href);
  const id = url.searchParams.get(PARAM);
  if (id === null) return roomOfTab();
  const entries = readHandoffs();
  const room = entries.find((entry) => entry.id === id)?.room ?? null;
  if (room) {
    rememberRoomForTab(room);
    writeHandoffs(entries.filter((entry) => entry.id !== id));
  }
  url.searchParams.delete(PARAM);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  return room ?? roomOfTab();
}
