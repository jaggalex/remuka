import { useEffect } from "react";
import { Button } from "@remo/ui";
import { useI18n } from "../i18n";
import { stopMultiSelect, useMultiSelecting } from "../multiSelect";

/** Says that taps choose now, how many objects are chosen, and ends it (ADR-364 §4). */
export function MultiSelectBar({ count: chosen, blocked }: {
  /** How many objects are selected; choosing ends when nothing is left. */
  count: number;
  /** Something else owns the board: an editor, an armed tool, a presentation, a reader's room. */
  blocked: boolean;
}) {
  const { t, count } = useI18n();
  const on = useMultiSelecting();
  const over = blocked || chosen === 0;
  useEffect(() => {
    if (on && over) stopMultiSelect();
  }, [on, over]);
  useEffect(() => stopMultiSelect, []);
  if (!on || over) return null;
  return (
    <div className="multi-select-bar" role="toolbar" aria-label={t("select.manyBar")}>
      <span role="status">{count("objects", chosen)}</span>
      <Button variant="secondary" size="compact" onClick={stopMultiSelect}>{t("select.done")}</Button>
    </div>
  );
}
