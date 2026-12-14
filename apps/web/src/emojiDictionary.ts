export type Entry = { unicode: string; label: string; tags?: string[]; group?: number; skins?: Entry[] };

/** Load only the active language, and only while someone is choosing an icon. */
export async function dictionary(lang: string): Promise<Entry[]> {
  const { default: rows } = lang === "ru"
    ? await import("emojibase-data/ru/compact.json")
    : await import("emojibase-data/en/compact.json");
  return (rows as Entry[]).filter((row) => row.group != null)
    .flatMap((row) => [row, ...(row.skins ?? [])]);
}
