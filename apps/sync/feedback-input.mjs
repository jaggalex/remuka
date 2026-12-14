import { createHash, randomBytes } from "node:crypto";
import { feedbackTextError } from "@remo/model/feedback-text";
import { CommandError } from "./command-error.mjs";
import { appendSetCookie, cookies } from "./http-boundary.mjs";
import { isEmail } from "./iam.mjs";

const duration = 24 * 60 * 60;
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const uuid = (s) => typeof s === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const cookieName = "remo_tour_guest";
const contextName = "remo_tour_context";

// A single device may have several tour tabs. Discard the anonymous browser
// context on sign-in, even when the person signs out again in a different tab.
export function endAnonymousFeedback(request, response, secure) {
  if (cookies(request)[contextName]) {
    appendSetCookie(
      response,
      `remo_tour_context=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`,
    );
  }
}

// Only the hash goes into feedback records. Issued time, publication and sign-in
// session are part of that hash so changing them cannot extend access to a thread.
export function guestIdentity(request, publicationId, session, now = Date.now()) {
  const jar = cookies(request);
  const raw = jar[cookieName];
  const binding = session?.sessionId ?? jar[contextName];
  if (!binding) return null;
  if (!raw || !/^\d{13}\.[\w-]{43}\.[a-f0-9]{64}$/.test(raw)) return null;
  const [issued, token, tag] = raw.split(".");
  const age = now - Number(issued);
  if (age < 0 || age >= duration * 1000) return null;
  if (tag !== digest(issued, token, publicationId, binding)) return null;
  return {
    guestHash: digest("feedback", raw, publicationId, binding),
    guestExpiresAt: new Date(Number(issued) + duration * 1000).toISOString(),
  };
}

export function guestCookie(request, release, session, secure, now = Date.now(), response) {
  if (!release.allowFeedback || guestIdentity(request, release.publicationId, session, now)) return null;
  const seconds = Math.min(duration, Math.floor((Date.parse(release.expiresAt) - now) / 1000));
  if (!(seconds > 0)) return null;
  const token = randomBytes(32).toString("base64url");
  let binding = session?.sessionId;
  if (!binding) {
    const prior = cookies(request)[contextName];
    binding = prior && /^[\w-]{43}$/.test(prior) ? prior : randomBytes(32).toString("base64url");
    appendSetCookie(
      response,
      `remo_tour_context=${binding}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${duration}${secure ? "; Secure" : ""}`,
    );
  }
  const tag = digest(String(now), token, release.publicationId, binding);
  return `remo_tour_guest=${now}.${token}.${tag}; Path=/api/publications/${release.publicationId}; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
}

function bad(code = "BAD_INPUT") {
  throw new CommandError(code, "invalid feedback command");
}

function plain(value, limit, optional = false) {
  if (
    typeof value !== "string" ||
    value.length > limit ||
    !value.isWellFormed() ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
    bad();
  const trimmed = value.trim();
  if (
    ((!optional || trimmed) && !trimmed.replace(/\p{Cf}/gu, "").trim()) ||
    (optional && /[\r\n\t]/.test(value))
  )
    bad();
  const error = feedbackTextError(trimmed);
  if (error) bad(error);
  return trimmed;
}

export function feedbackInput(input, guest) {
  const action = input.action;
  const fields = ["action"];
  if (guest) {
    if (typeof input.key !== "string" || !/^[\w-]{43}$/.test(input.key)) {
      throw new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
    }
    fields.push("key");
  }
  if (action !== "list" && action !== "frame") {
    if (!uuid(input.requestId)) bad();
    fields.push("requestId");
  }
  if (action !== "ask" && action !== "purge" && (action !== "list" || input.threadId !== undefined)) {
    if (!uuid(input.threadId)) bad();
    fields.push("threadId");
  }
  switch (action) {
    case "list":
      if (
        input.offset !== undefined &&
        (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > 1000000)
      )
        bad();
      fields.push("offset");
      break;
    case "ask":
      if (!guest || !uuid(input.stepId)) bad();
      if (input.offsetMs !== undefined && (!Number.isInteger(input.offsetMs) || input.offsetMs < 0 || input.offsetMs >= 120000)) bad();
      fields.push("name", "stepId", "text", "offsetMs");
      if (input.name !== undefined) input.name = plain(input.name, 80, true);
      input.text = plain(input.text, 4000);
      break;
    case "reply":
      fields.push("text");
      input.text = plain(input.text, 4000);
      break;
    case "report":
      if (!guest) bad();
      break;
    case "frame":
    case "delete":
    case "hide":
      if (guest) bad();
      break;
    case "purge":
      if (guest || !uuid(input.publicationId)) bad();
      fields.push("publicationId");
      break;
    case "contact":
      if (
        !guest ||
        !["ru", "en"].includes(input.locale) ||
        typeof input.email !== "string" ||
        input.email.length > 254 ||
        !/^[^\s<>,;:"\\\x00-\x1f]+$/u.test(input.email) ||
        !isEmail(input.email)
      )
        bad();
      fields.push("email", "locale");
      break;
    case "verify":
      if (!guest || typeof input.code !== "string" || !/^\d{6}$/.test(input.code)) bad("INVALID_CODE");
      fields.push("code");
      break;
    default:
      bad();
  }
  if (!Object.keys(input).every((k) => fields.includes(k))) bad();
  return input;
}
