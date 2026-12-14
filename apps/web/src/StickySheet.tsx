import { StickerVisualButton } from "./StickerVisualButton";
import { Button } from "@remo/ui";
import { useI18n } from "./i18n";
import { barContent, BarControl } from "./object-panel/ObjectBar";
import type { StickyBarActions, StickyBarTarget } from "./object-panel/stickyTypes";

/**
 * The sticker panel on a narrow screen (ADR-320, the design's M04/M05).
 *
 * A bottom sheet, not the floating bar: the two sides are named in full, the way back to
 * the section stays reachable, and the same object menu opens from More.
 */
export function StickySheet({
  target,
  actions,
  backTo,
}: {
  target: StickyBarTarget | null;
  actions: StickyBarActions;
  backTo: { name: string; onClick: () => void } | null;
}) {
  const { t } = useI18n();
  if (!target) return null;
  return (
    <div className="sticker-sheet" role="toolbar" aria-label={t("sticky.properties")}>
      {barContent("stickerSheet", <>
        {backTo && (
          <BarControl id="section.back">
            <Button variant="ghost" size="compact" className="sticker-sheet-back" onClick={() => actions.run("section.back", backTo.onClick)}>
              {t("sticky.backToSection", { name: backTo.name })}
            </Button>
          </BarControl>
        )}
        <BarControl id="sticky.front">
          <Button variant="secondary" size="compact" icon="text" onClick={actions.editFront}>
            {t("sticky.editFront")}
          </Button>
        </BarControl>
        <BarControl id="sticky.back">
          <Button
            variant="secondary"
            size="compact"
            icon="sticky-back"
            onClick={target.hasBack ? actions.editBack : actions.addBack}
          >
            {target.hasBack ? t("sticky.editBack") : t("sticky.addBack")}
          </Button>
        </BarControl>
        <BarControl id="sticky.visual">
          <StickerVisualButton key={target.id} target={target} actions={actions} mobile />
        </BarControl>
        <BarControl id="more">
          <Button
            variant="ghost"
            size="compact"
            icon="more"
            data-object-menu=""
            aria-haspopup="menu"
            onClick={(event) => actions.openMenu(event.currentTarget)}
          >
            {t("inspector.moreActions")}
          </Button>
        </BarControl>
      </>)}
    </div>
  );
}
