import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { feedbackInput, guestCookie, guestIdentity } from "./feedback-input.mjs";

const blank = { headers: {} };
const release = {
  publicationId: randomUUID(),
  allowFeedback: true,
  expiresAt: new Date(Date.now() + 2 * 86400000).toISOString(),
};
const data = {
  action: "ask",
  stepId: randomUUID(),
  requestId: randomUUID(),
  key: "a".repeat(43),
  text: "Goal?",
};
it("separates guest browser, publication, login session and expiry", () => {
  const time = Date.now();
  const session = { sessionId: randomUUID() };
  const first = guestCookie(blank, release, session, true, time);
  expect(first).toContain("HttpOnly; SameSite=Strict; Max-Age=86400; Secure");
  const req = { headers: { cookie: first.split(";")[0] } };
  const identity = guestIdentity(req, release.publicationId, session, time);
  expect(identity.guestHash).toMatch(/^[a-f0-9]{64}$/);
  expect(guestCookie(req, release, session, true, time + 900)).toBeNull();
  expect(guestIdentity(req, randomUUID(), session, time)).toBeNull();
  expect(guestIdentity(req, release.publicationId, null, time)).toBeNull();
  expect(guestIdentity(req, release.publicationId, session, time + 86400000)).toBeNull();
  expect(guestCookie(blank, { ...release, allowFeedback: false }, session, true)).toBeNull();
  expect(
    guestCookie(blank, { ...release, expiresAt: new Date(time + 55000).toISOString() }, session, false, time),
  ).toContain("Max-Age=55");
  expect(
    guestIdentity(
      { headers: { cookie: req.headers.cookie.replace(String(time), String(time + 5)) } },
      release.publicationId,
      session,
      time + 10,
    ),
  ).toBeNull();
});
it("accepts plain feedback only, with server-owned identities and anchors", () => {
  expect(feedbackInput({ ...data, name: " Анна " }, true).name).toBe("Анна");
  for (const extra of [
    { text: " " },
    { name: "\u200B" },
    { name: "x".repeat(81) },
    { name: "Bob\nTeam" },
    { text: "x".repeat(4001) },
    { text: "\u0000" },
    { text: "\uD800" },
    { stepId: 123 },
    { offsetMs: null },
    { offsetMs: 120000 },
    { offsetMs: -1 },
    { offsetMs: 1.5 },
    { offsetMs: "0" },
    { accentId: randomUUID() },
    { verified: true },
    { guestHash: "other" },
    { author: "team" },
    { text: {} },
    { text: "телеграм.рф" },
    { name: "www.site.org" },
    { text: "<script>test</script>" },
    { text: "[Plan](/board)" },
  ]) {
    expect(() => feedbackInput({ ...data, ...extra }, true)).toThrow();
  }
  expect(() => feedbackInput(data, false)).toThrow();
  for (const action of ["hide", "frame", "delete", "purge"]) {
    expect(() =>
      feedbackInput(
        {
          action,
          key: data.key,
          requestId: data.requestId,
          publicationId: randomUUID(),
          threadId: randomUUID(),
        },
        true,
      ),
    ).toThrow();
  }
  expect(() =>
    feedbackInput(
      { action: "reply", requestId: randomUUID(), threadId: randomUUID(), text: "site.org" },
      false,
    ),
  ).toThrow();
});
