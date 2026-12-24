import type { TranslationKey } from "./i18n";

/**
 * The six live reactions (ADR-104 amendment).
 *
 * One list for the board bursts and for the picker in the facilitation menu: an emoji is
 * content the person sends, never an interface icon (ADR-119, Ш6).
 */
export const REACTIONS: ReadonlyArray<{ emoji: string; key: TranslationKey }> = [
  { emoji: "👍", key: "reactions.like" },
  { emoji: "❤️", key: "reactions.love" },
  { emoji: "🔥", key: "reactions.fire" },
  { emoji: "😮", key: "reactions.wow" },
  { emoji: "🎉", key: "reactions.cheer" },
  { emoji: "👏", key: "reactions.clap" },
];

export type Reaction = (typeof REACTIONS)[number];

/** The command that sends this reaction, in the menu row and in the search. */
export function reactionCommandId(reaction: Reaction): string {
  return `run.reaction.${reaction.key.replace("reactions.", "")}`;
}

/**
 * The reaction a command sends, looked up by the command's id. A position in a list is not
 * an identity: one more command without a menu row shifted every emoji by one.
 */
export function reactionOf(commandId: string): Reaction | undefined {
  return REACTIONS.find((reaction) => reactionCommandId(reaction) === commandId);
}
