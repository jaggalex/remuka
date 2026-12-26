import type { TextMarks, Widget } from "@remo/model";
import { useI18n } from "./i18n";
import { StickyBar, type StickyBarActions, type StickyBarTarget } from "./StickyBar";
import { StickySheet } from "./StickySheet";

/**
 * The sticker panel at both widths: a floating bar on a wide screen, a bottom sheet on
 * a narrow one, with the way back to the section the sticker belongs to (ADR-320).
 */
export function StickyLayer({
  target,
  actions,
  editing,
  formatSelection,
  clearSelection,
  viewport,
  resolve,
  onSelect,
}: {
  target: StickyBarTarget | null;
  actions: StickyBarActions;
  editing: boolean;
  formatSelection: (mark: keyof TextMarks) => void;
  clearSelection: () => void;
  viewport: { width: number; height: number };
  resolve: (id: string) => Widget | undefined;
  onSelect: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const widget = target ? resolve(target.id) : undefined;
  const parent = widget?.parentId ? resolve(widget.parentId) : undefined;
  const backTo =
    parent?.type === "frame"
      ? {
          name: parent.title?.trim() || t("section.title.placeholder"),
          onClick: () => onSelect([parent.id]),
        }
      : null;

  if (viewport.width <= 900 && target?.kind === "note" && target.editable && !editing) {
    return <StickySheet target={target} actions={actions} backTo={backTo} />;
  }
  return (
    <StickyBar
      target={target}
      actions={actions}
      editing={editing}
      formatSelection={formatSelection}
      clearSelection={clearSelection}
    />
  );
}
