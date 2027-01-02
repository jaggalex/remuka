import { pickInRect } from "@remo/canvas";
import { carriedBySelection, type Widget } from "@remo/model";
import { internalConnectors } from "./canvasGeometry";

/**
 * What a marquee over the canvas selects (ADR-379 §2).
 *
 * A section counts when the marquee holds all of it, and then it stands for its contents, as
 * it does after a click: they travel, copy and go with it, so choosing them as well would say
 * the same thing twice. A locked section carries the lock, not its contents: those are chosen
 * beside it, because a command acts on what is not locked (ADR-367). A section the marquee
 * only crosses is left out, and the objects it touches inside are chosen one by one.
 */
export function marqueeSelection(
  widgets: Widget[],
  rect: { x: number; y: number; width: number; height: number },
  before: readonly string[],
  isCardOfKanban: (widget: Widget) => boolean,
  layouts?: Parameters<typeof internalConnectors>[2],
): string[] {
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const resolve = (id: string) => byId.get(id);
  const touched = [...new Set([...before, ...pickInRect(widgets, rect, isCardOfKanban).map((widget) => widget.id)])];
  const sections = touched.filter((id) => {
    const widget = byId.get(id);
    return widget?.type === "frame" && !widget.locked;
  });
  const carriers = new Set(sections);
  const chosen = touched.filter((id) => {
    const widget = byId.get(id);
    return !widget || !carriedBySelection(widget, carriers, resolve);
  });
  // A line joins the selection only when both of its ends do (ADR-138). An end inside a chosen
  // section counts; a line that runs inside one section goes with it.
  const ends = new Set([
    ...touched,
    ...(sections.length ? widgets.filter((widget) => carriedBySelection(widget, carriers, resolve)).map((widget) => widget.id) : []),
  ]);
  const withinOne = (line: Widget) => {
    const [from, to] = [line.start?.item, line.end?.item].map((id) => (id ? byId.get(id) : undefined));
    return Boolean(from && to) && sections.some((id) => {
      const section = new Set([id]);
      return carriedBySelection(from!, section, resolve) && carriedBySelection(to!, section, resolve);
    });
  };
  const lines = internalConnectors(widgets, ends, layouts).filter((line) => !withinOne(line));
  return [...new Set([...chosen, ...lines.map((line) => line.id)])];
}
