/**
 * Who you are in the room.
 *
 * A guest is a display name plus a colour, kept in localStorage so it survives a
 * reload. A signed-in person is named by the account instead; the guest name is kept
 * aside and returns on sign-out (ADR-149). `?user=Name` names one tab explicitly so a
 * test or a screenshot can show two people without a second account.
 */
export interface Identity {
  name: string;
  color: string;
  /** The name this browser uses when nobody is signed in. */
  guestName?: string;
  guestNameConfirmed?: boolean;
  /** `?user=` chose this tab's name, even for a signed-in account. */
  override?: boolean;
}

const COLORS = [
  "#2d9bf0",
  "#8fd14f",
  "#ff9f4c",
  "#9510ac",
  "#f24726",
  "#00b8a9",
  "#e598b2",
];

const STORAGE_KEY = "remo.identity";

function randomName(): string {
  const suffix = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `Guest ${suffix}`;
}

export function loadIdentity(): Identity {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("user");

  let stored: Identity | null = null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) stored = JSON.parse(raw) as Identity;
  } catch {
    stored = null;
  }

  // `stored.name` from before this record was always the guest name.
  const guestName = stored?.guestName ?? stored?.name ?? randomName();
  const identity: Identity = {
    name: fromQuery ?? guestName,
    guestName,
    guestNameConfirmed: stored?.guestNameConfirmed ?? Boolean(stored?.guestName && !/^Guest [0-9a-f]{4}$/.test(guestName)),
    color: stored?.color ?? COLORS[Math.floor(Math.random() * COLORS.length)]!,
    override: Boolean(fromQuery),
  };

  saveIdentity(identity);
  return identity;
}

/** Browse without carrying a test override or an account name into the next reload. */
export function guestIdentity(identity: Identity): Identity {
  return { ...identity, name: identity.guestName ?? randomName(), override: false };
}

export function saveIdentity(identity: Identity): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    /* private mode — identity simply does not persist */
  }
}

/**
 * The room address in the path (`/r/<slug>`), or null on the organisation home
 * (ADR-336). The address is resolved once at boot; the rest of the app keeps using the
 * immutable board id exactly as before.
 */
export function roomAddressFromUrl(): string | null {
  const match = /^\/r\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

let resolvedRoom: { id: string; slug: string; title?: string } | null = null;

/** Called by the room entry once the address resolved to an admitted room. */
export function setResolvedRoom(room: { id: string; slug: string; title?: string } | null): void {
  resolvedRoom = room;
}

/** The room id for the API and the socket; null on the organisation home (ADR-168). */
export function roomFromUrl(): string | null {
  return resolvedRoom?.id ?? null;
}

/** The public address of the open room, for links that must stay readable (ADR-336). */
export function currentSlug(): string | null {
  return resolvedRoom?.slug ?? null;
}

/** The one builder for a room link; a second spelling of `/r/` is a defect (ADR-336). */
export function roomLink(slug: string): string {
  return `/r/${encodeURIComponent(slug)}`;
}

/** `?version=` selects a saved snapshot inside the room (ADR-333). */
export function versionFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("version");
}

/** The board id used by the API and the socket; the address is resolved before this. */
export function currentRoom(fallback = "board-main"): string {
  return roomFromUrl() ?? fallback;
}

/**
 * Where the sync service lives.
 *
 * Default is the app's own origin: the dev server proxies `/sync` (websockets
 * included) to the sync service, so a teammate on another machine needs exactly one
 * port forwarded and CORS never applies. `VITE_SYNC_URL` overrides it for setups
 * where the service is reached directly.
 */
export function syncUrl(): string {
  const configured = import.meta.env.VITE_SYNC_URL as string | undefined;
  if (configured) return configured;

  const secure = window.location.protocol === "https:";
  const host = window.location.host || "localhost:1234";
  return `${secure ? "wss:" : "ws:"}//${host}/sync`;
}
