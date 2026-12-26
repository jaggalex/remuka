import type { BarPlacement } from "./barSpot";
import { IconButton } from "@remo/ui";
import { useI18n } from "../i18n";
import { startMultiSelect } from "../multiSelect";
import { BarControl, ObjectBar } from "./ObjectBar";
import { PeekButton } from "./PeekButton";

export interface MoreBarTarget {
  id: string;
  placement: BarPlacement;
  /** A two-sided sticker: its other side is one tap away (ADR-325). */
  peek: boolean;
}

/**
 * The bar of a selection that has no bar of its own (ADR-364 §2).
 *
 * A finger has no right button and no Shift+F10, so a frame, a table, a kanban, a card, a
 * locked object and anything a reader selects carry this one: `⋯`, «Select several» and,
 * for a two-sided sticker, its other side. The rows are the object menu's; nothing is decided here.
 */
export function MoreBar({ target, readOnly, onPeek, openMenu }: {
  target: MoreBarTarget | null;
  /** A reader has nothing to do with several objects at once. */
  readOnly: boolean;
  onPeek: () => void;
  openMenu: (anchor: HTMLElement) => void;
}) {
  const { t } = useI18n();
  if (!target) return null;
  return (
    <ObjectBar bar="touchEntry" className="more-bar" placement={target.placement} label={t("sticky.properties")}>
      <BarControl id="sticky.peek">
        {target.peek && <PeekButton id={target.id} onPeek={onPeek} />}
      </BarControl>
      <BarControl id="select.many">
        {!readOnly && (
          <IconButton icon="status-done" size="compact" label={t("select.many")} onClick={startMultiSelect} />
        )}
      </BarControl>
      <BarControl id="more">
        <IconButton icon="more" size="compact" label={t("inspector.moreActions")} aria-haspopup="menu"
          data-object-menu="" onClick={(event) => openMenu(event.currentTarget)} />
      </BarControl>
    </ObjectBar>
  );
}
