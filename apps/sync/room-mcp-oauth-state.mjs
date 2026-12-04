import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { canonicalAppOrigin } from "./origins.mjs";
import { kekFromEnv } from "./secrets.mjs";

const loopback = (hostname) => ["127.0.0.1", "[::1]", "localhost"].includes(hostname);
export const consentLifetime = 10 * 60 * 1000;

export function roomMcpOrigin(env = process.env) {
  const origin = canonicalAppOrigin(env);
  if (!origin) return null;
  const url = new URL(origin);
  return url.protocol === "https:" || loopback(url.hostname) ? origin : null;
}

export function boardForResource(resource, origin) {
  if (typeof resource !== "string" || resource.length > 2000) return null;
  const prefix = origin + "/api/room-mcp/";
  if (!resource.startsWith(prefix)) return null;
  try {
    const encoded = resource.slice(prefix.length);
    const id = decodeURIComponent(encoded);
    if (!id || id.length > 256 || /[\x00-\x1f\x7f/\\]/.test(id) || id === "." || id === "..") return null;
    return encodeURIComponent(id) === encoded ? id : null;
  } catch {
    return null;
  }
}

// No network fetches of client metadata. Public native clients register a loopback
// callback. Operators can additionally enable exact HTTPS callbacks for hosted clients.
export function validCallback(value, env = process.env) {
  if (typeof value !== "string" || value.length > 512) return false;
  try {
    const u = new URL(value);
    if (u.href !== value || u.username || u.password || u.hash || u.search) return false;
    if (u.protocol === "http:" && loopback(u.hostname)) return true;
    return u.protocol === "https:" && String(env.REMO_MCP_REDIRECT_URIS ?? "")
      .split(",").map((entry) => entry.trim()).includes(value);
  } catch {
    return false;
  }
}

export function registeredCallback(callback, registrations) {
  if (!validCallback(callback)) return false;
  const uri = new URL(callback);
  return registrations.some((registered) => {
    if (registered === callback) return true;
    // RFC 8252 §8.4 allows the loopback listener to use a new ephemeral port.
    if (uri.protocol !== "http:" || !loopback(uri.hostname)) return false;
    const candidate = new URL(registered);
    candidate.port = uri.port;
    return candidate.href === uri.href;
  });
}

// Client registrations and short-lived browser requests carry authenticated state;
// replicas share the deployment key. No database rows are allocated before consent.
function cipherKey(origin, purpose) {
  const kek = kekFromEnv();
  return kek && hkdfSync("sha256", kek.key, origin, "room-mcp-oauth-v1:" + purpose, 32);
}

export function sealState(value, origin, purpose) {
  const key = cipherKey(origin, purpose);
  if (!key) throw new Error("Missing OAuth installation key");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openState(token, origin, purpose) {
  if (typeof token !== "string" || token.length > 7000 || !/^[\w-]+$/.test(token)) return null;
  try {
    const key = cipherKey(origin, purpose);
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token || bytes.length < 29 || !key) return null;
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  } catch {
    return null;
  }
}

export function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

// A one-time code locates its pending grant only with the exact client, redirect,
// resource and S256 verifier. The store swaps the hash atomically on redemption.
export function pendingSecret(code, clientId, redirect, resource, challenge) {
  return JSON.stringify(["room-mcp-code-v1", code, clientId, redirect, resource, challenge]);
}
