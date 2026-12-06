/**
 * A room's public address (ADR-336).
 *
 * The address is a name, not a capability: access is still decided on the room. This
 * module only turns a title into a readable ASCII slug and validates a name the owner
 * chose. It is deliberately free of I/O, so the same rules run at creation, at
 * migration and in the tests.
 */
import { randomBytes } from "node:crypto";

export const ADDRESS_MIN = 3;
export const ADDRESS_MAX = 64;
/** The generated suffix; no 0/o, 1/l or i, so it cannot spell a word or be misread. */
export const SUFFIX_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const SUFFIX_LENGTH = 5;
export const BASE_MAX = 48;

/**
 * Names a room may not take. Everything lives under `/r/`, so only future room routes
 * matter; the rest is cheap insurance against a later path.
 */
export const RESERVED_ADDRESSES = new Set([
  "api",
  "assets",
  "claim",
  "guide",
  "invite",
  "legal",
  "login",
  "new",
  "operator",
  "settings",
  "signup",
  "unlock",
]);

const TRANSLITERATION = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  // The same table covers the other Cyrillic letters the product may see.
  і: "i",
  ї: "i",
  є: "e",
  ґ: "g",
  ў: "u",
};

/**
 * A fixed transliteration, not a locale library: the same title must produce the same
 * address on every host, and the backfill must match creation.
 */
export function transliterate(value) {
  return String(value ?? "")
    .toLowerCase()
    .split("")
    .map((character) => {
      if (/[a-z0-9]/.test(character)) return character;
      return TRANSLITERATION[character] ?? "-";
    })
    .join("")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, BASE_MAX)
    .replace(/-+$/g, "");
}

/** A suffix that is cheap to retry and impossible to confuse with a word. */
export function randomSuffix(bytes = randomBytes) {
  const buffer = bytes(SUFFIX_LENGTH);
  let suffix = "";
  for (let index = 0; index < SUFFIX_LENGTH; index += 1) {
    suffix += SUFFIX_ALPHABET[buffer[index] % SUFFIX_ALPHABET.length];
  }
  return suffix;
}

/**
 * The address a new room receives. The random part is what lets two rooms share a title
 * (ADR-336); the caller retries when the database reports a collision.
 */
export function addressFor(title, bytes = randomBytes) {
  const base = transliterate(title) || "room";
  return `${base}-${randomSuffix(bytes)}`;
}

/**
 * A chosen address, exactly as typed. The caller reports the reason; it never repairs
 * the name, because the owner is about to copy it.
 */
export function validateAddress(value) {
  const slug = String(value ?? "").trim().toLowerCase();
  if (!slug) return { ok: false, code: "ADDRESS_REQUIRED" };
  if (slug.length < ADDRESS_MIN) return { ok: false, code: "ADDRESS_TOO_SHORT" };
  if (slug.length > ADDRESS_MAX) return { ok: false, code: "ADDRESS_TOO_LONG" };
  if (!/^[a-z0-9-]+$/.test(slug)) return { ok: false, code: "ADDRESS_CHARS" };
  if (slug.startsWith("-") || slug.endsWith("-") || slug.includes("--")) {
    return { ok: false, code: "ADDRESS_HYPHENS" };
  }
  if (RESERVED_ADDRESSES.has(slug)) return { ok: false, code: "ADDRESS_RESERVED" };
  return { ok: true, slug };
}

/**
 * Free-looking variants shown after a refusal. The server checks them; this function
 * only proposes, so it never decides that a name is free.
 */
export function addressVariants(value, count = 3) {
  const base = transliterate(value).slice(0, BASE_MAX).replace(/-+$/g, "") || "room";
  return Array.from({ length: count }, (_, index) => `${base}-${index + 2}`);
}
