import { createPortal } from "react-dom";
import { useState, useEffect } from "react";
import { Button, Dialog, IconButton, Input, Tooltip } from "@remo/ui";
import { paintStickerVisual } from "@remo/canvas";
import { stickerArtKeys, validFrontVisual, type FrontVisual } from "@remo/model/front-visual";
import { dictionary, type Entry } from "./emojiDictionary";
import { useI18n, type TranslationKey } from "./i18n";
import type { StickyBarTarget, StickyBarActions } from "./object-panel/stickyTypes";
import "./styles/sticker-visual.css";

const presets = ["🚀", "🔥", "🎯", "📌", "🧩", "💡", "💬", "🔍", "🌱", "💜", "👍", "🥳"];
export function VisualSample({ visual }: { visual: FrontVisual }) {
  return (
    <canvas
      aria-hidden="true"
      width={128}
      height={128}
      className="visual-sample"
      ref={(el) => {
        const ctx = el?.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, 128, 128);
          paintStickerVisual(ctx, visual, 64, 64, 120);
        }
      }}
    />
  );
}

function EmojiChoices({ choose, selected }: { choose: (value: FrontVisual) => void; selected?: FrontVisual }) {
  const { lang, t } = useI18n();
  const [rows, setRows] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(48);
  useEffect(() => {
    let active = true;
    dictionary(lang)
      .then((entries) => {
        if (active) setRows(entries.filter((row) => validFrontVisual({ kind: "emoji", value: row.unicode })));
      })
      .catch(() => {
        if (active) setRows([]);
      });
    return () => {
      active = false;
    };
  }, [lang]);
  const search = query.trim().toLowerCase();
  const results = search
    ? rows
        .filter((row) => [row.unicode, row.label, ...(row.tags ?? [])].join(" ").toLowerCase().includes(search))
        .map((row) => row.unicode)
    : [...presets, ...rows.map((row) => row.unicode)];
  if (validFrontVisual({ kind: "emoji", value: search })) results.unshift(search);
  if (!search && selected?.kind === "emoji") results.unshift(selected.value);
  const choices = [...new Set(results)];
  return (
    <>
      <Input
        type="search"
        label={t("home.emoji")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(48);
        }}
      />
      <div className="room-emoji-results">
        <div className="home-emoji-grid">
          {choices.slice(0, limit).map((value) => (
            <Button
              variant="ghost"
              type="button"
              key={value}
              selected={selected?.kind === "emoji" && selected.value === value}
              onClick={() => choose({ kind: "emoji", value })}
            >
              {value}
            </Button>
          ))}
        </div>
        {!choices.length && <p>{t("home.emojiEmpty")}</p>}
        {choices.length > limit && (
          <Button variant="ghost" onClick={() => setLimit(limit + 48)}>
            {t("home.emojiMore")}
          </Button>
        )}
      </div>
    </>
  );
}

export function StickerVisualButton({
  target,
  actions,
  mobile,
}: {
  target: StickyBarTarget;
  actions: StickyBarActions;
  mobile?: boolean;
}) {
  const { t, stickerVisuals } = useI18n();
  const [open, setOpen] = useState(false);
  const [emoji, setEmoji] = useState(false);
  if (!stickerVisuals || target.kind !== "note" || !target.editable || target.side === "back") return null;
  const selected = target.frontVisual;
  const title = t("visual.title");
  function show() {
    setEmoji(selected?.kind === "emoji");
    setOpen(true);
  }
  function choose(visual: FrontVisual | null) {
    actions.setVisual(visual);
    setOpen(false);
  }
  return (
    <>
      {mobile ? (
        <Button icon="image" size="compact" variant="secondary" onClick={show}>
          {title}
        </Button>
      ) : (
        <Tooltip label={title}>
          <IconButton label={title} size="compact" icon="image" onClick={show} />
        </Tooltip>
      )}
      {open &&
        createPortal(
          <Dialog size="sm" title={title} onClose={() => setOpen(false)}>
            <div className="visual-picker" onPointerDown={(e) => e.stopPropagation()}>
              <div className="visual-tabs">
                <Button
                  size="compact"
                  variant={!emoji ? "primary" : "ghost"}
                  selected={!emoji}
                  onClick={() => setEmoji(false)}
                >
                  {t("visual.drawings")}
                </Button>
                <Button
                  size="compact"
                  variant={emoji ? "primary" : "ghost"}
                  selected={emoji}
                  onClick={() => setEmoji(true)}
                >
                  {t("visual.emoji")}
                </Button>
              </div>
              {emoji ? (
                <EmojiChoices selected={selected} choose={choose} />
              ) : (
                <div className="visual-grid">
                  {stickerArtKeys.map((key) => {
                    const label = t(("visual." + key.slice(3)) as TranslationKey);
                    const visual = { kind: "art", key } as const;
                    return (
                      <Button
                        variant="ghost"
                        key={key}
                        type="button"
                        aria-label={label}
                        title={label}
                        selected={selected?.kind === "art" && selected.key === key}
                        onClick={() => choose(visual)}
                      >
                        <VisualSample visual={visual} />
                      </Button>
                    );
                  })}
                </div>
              )}
              {selected && (
                <Button variant="ghost" onClick={() => choose(null)}>
                  {t("visual.remove")}
                </Button>
              )}
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}
