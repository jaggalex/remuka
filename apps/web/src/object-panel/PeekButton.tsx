import { IconButton } from "@remo/ui";
import { useI18n } from "../i18n";
import { usePeek } from "../peekStore";

/** The other side of a two-sided sticker for one person, where Space is not at hand (ADR-325). */
export function PeekButton({ id, onPeek }: { id: string; onPeek: () => void }) {
  const { t } = useI18n();
  const on = usePeek()?.id === id;
  return <IconButton icon="eye" size="compact" label={t("sticky.peek")} selected={on} aria-pressed={on} onClick={onPeek} />;
}
