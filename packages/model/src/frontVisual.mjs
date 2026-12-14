export const stickerArtKeys = Object.freeze([
  "v1/idea",
  "v1/rocket",
  "v1/goal",
  "v1/done",
  "v1/show",
  "v1/ask",
  "v1/copy",
  "v1/delegate",
  "v1/flag",
  "v1/clock",
  "v1/heart",
  "v1/search",
]);

// Older browsers can still open the room and draw built-in illustrations.
let emoji;
try {
  emoji = new RegExp("^\\p{RGI_Emoji}$", "v");
} catch {
  emoji = null;
}

export function validFrontVisual(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 2 ||
    !Object.hasOwn(value, "kind")
  )
    return false;
  if (value.kind === "art") return Object.hasOwn(value, "key") && stickerArtKeys.includes(value.key);
  return (
    value.kind === "emoji" &&
    Object.hasOwn(value, "value") &&
    typeof value.value === "string" &&
    value.value.length <= 32 &&
    !/^\p{Emoji_Modifier}$/u.test(value.value) &&
    emoji?.test(value.value) === true
  );
}
