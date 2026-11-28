import { Button } from "@remo/ui";
import { useI18n } from "./i18n";
import type { StickyBarActions, StickyBarTarget } from "./object-panel/stickyTypes";

/**
 * The sticker panel on a narrow screen (ADR-320, the design's M04/M05).
 *
 * A bottom sheet, not the floating bar: the two sides are named in full, the way back to
 * the section stays reachable, and everything rarer is one tap away in properties.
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
      {backTo && (
        <Button
          variant="ghost"
          size="compact"
          className="sticker-sheet-back"
          onClick={backTo.onClick}
        >
          {t("sticky.backToSection", { name: backTo.name })}
        </Button>
      )}
      <Button variant="secondary" size="compact" icon="text" onClick={actions.editFront}>
        {t("sticky.editFront")}
      </Button>
      <Button
        variant="secondary"
        size="compact"
        icon="sticky-back"
        onClick={target.hasBack ? actions.editBack : actions.addBack}
      >
        {target.hasBack ? t("sticky.editBack") : t("sticky.addBack")}
      </Button>
      <Button variant="ghost" size="compact" icon="more" onClick={actions.openProperties}>
        {t("inspector.moreActions")}
      </Button>
    </div>
  );
}
