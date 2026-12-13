// Feedback is always displayed as plain text. This check is a writing rule,
// not an HTML sanitizer. Normalize only for detection, never change the message.
const host =
  /(?:^|[^\p{L}\p{N}-])[\p{L}\p{N}-]{1,63}\.(?:\p{L}{2,63}|xn--[a-z0-9-]{2,59})(?![\p{L}\p{N}-])/iu;
const scheme =
  /(?:[a-z][a-z0-9+.-]{0,24}:\/\/|\/\/|www\.|(?:https?|javascript|vbscript|data|mailto|tel|file|ftp|blob):)/i;

export function feedbackTextError(value) {
  const text = value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[。｡]/gu, ".");
  if (
    scheme.test(text) ||
    host.test(text) ||
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/u.test(text) ||
    /\]\s*[(\[]|^\s*\[[^\]\n]+\]:/mu.test(text)
  )
    return "FEEDBACK_LINK";
  if (/<\s*(?:[!?/]|[a-z][^>]*>)|\x60|\*\*|__|~~|^\s*(?:#{1,6}|>)\s|\bon[a-z]+\s*=\s*["']/imu.test(text)) {
    return "FEEDBACK_MARKUP";
  }
  return null;
}
