import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { unionBox, worldToScreen, type Camera } from "@remo/canvas";
import { rotatedBounds, type Widget } from "@remo/model";
import { useEdge } from "./edges/canvasEdges";
import { useI18n } from "./i18n";
import { useCoarsePointer } from "./useCoarsePointer";
import { useOnceHint } from "./useOnceHint";

/** The round handle and its touch area hang this far outside the object, in screen pixels. */
const HANDLE_REACH = 34;

/**
 * The first-use hint: one plate at the bottom centre, shown until the action is learned
 * (ADR-266 §6, ADR-289).
 *
 * It used to disappear after six seconds or the first gesture, whether or not anybody
 * had learned the double click. Now the registry counts the action and the visits: after
 * three edits or five visits the plate never returns, and "Show the hints again" brings
 * it back. While a voting line is shown it is not rendered at all, because the line is
 * the only thing that belongs in that slot (ADR-119.4, Н1).
 *
 * Under a finger the plate names taps, and it steps aside while it would lie on the
 * selected object or its handles: on a phone there is no other place for it (ADR-360).
 */
export function CanvasHint({ allowed, suggestSeries, selected, camera, viewport }: {
  allowed: boolean;
  suggestSeries: boolean;
  selected: (Widget | undefined)[];
  camera: Camera;
  viewport: { width: number; height: number };
}) {
  const { t } = useI18n();
  const touch = useCoarsePointer();
  const series = useOnceHint("sticky.series", { active: allowed && suggestSeries });
  const basic = useOnceHint("canvas.doubleClickEdit", { active: allowed && !series.show, touch });
  const { show, variant } = series.show ? series : basic;

  const plate = useRef<HTMLDivElement | null>(null);
  const edge = useEdge("plate");
  const attach = useCallback((node: HTMLDivElement | null) => {
    plate.current = node;
    edge(node);
  }, [edge]);
  const [covers, setCovers] = useState(false);
  const bounds = touch
    ? unionBox(selected.filter((widget): widget is Widget => Boolean(widget)).map(rotatedBounds))
    : null;
  useLayoutEffect(() => {
    const element = plate.current;
    if (!element || !bounds) {
      setCovers(false);
      return;
    }
    const view = { x: 0, y: 0, ...viewport };
    const from = worldToScreen(camera, view, bounds);
    const to = worldToScreen(camera, view, { x: bounds.x + bounds.width, y: bounds.y + bounds.height });
    setCovers(
      element.offsetLeft < to.x + HANDLE_REACH && element.offsetLeft + element.offsetWidth > from.x - HANDLE_REACH &&
      element.offsetTop < to.y + HANDLE_REACH && element.offsetTop + element.offsetHeight > from.y - HANDLE_REACH,
    );
  });

  if (!show) return null;
  return (
    <div ref={attach} className="canvas-hint" role="status" data-aside={covers || undefined}>
      {t(variant.key)}
    </div>
  );
}
