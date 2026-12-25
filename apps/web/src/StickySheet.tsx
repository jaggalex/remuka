import { useCallback } from "react";
import { StickerVisualButton } from "./StickerVisualButton";
import { Button } from "@remo/ui";
import { useEdge } from "./edges/canvasEdges";
import { useI18n } from "./i18n";
import { barContent, BarControl } from "./object-panel/ObjectBar";
import { useClearOfObject } from "./object-panel/barSpot";
import { StickyPanel } from "./object-panel/StickyPanel";
import type { StickyBarActions, StickyBarTarget } from "./object-panel/stickyTypes";

/**
 * The sticker panel on a narrow screen (ADR-320, the design's M04/M05).
 *
 * A bottom sheet, not the floating bar: the two sides are named in full, the way back to
 * the section stays reachable. The last row is the wide screen's own bar, so no control is
 * lost with the width (ADR-364 §8).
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
  const edge = useEdge("sheet");
  const clear = useClearOfObject(target?.placement.about, true);
  // One element, two readers: the edges of the canvas and the place of the sheet itself.
  const attach = useCallback((node: HTMLDivElement | null) => {
    edge(node);
    clear(node);
  }, [clear, edge]);
  if (!target?.editable) return null;
  return (
    <div ref={attach} className="sticker-sheet" role="toolbar" aria-label={t("sticky.properties")}>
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
          <StickyPanel target={target} actions={actions} editing={false} sheet />
        </BarControl>
      </>)}
    </div>
  );
}
