import { Button } from "@remo/ui";
import { useI18n } from "./i18n";

/** The one action of a selected kanban that is worth a click from the canvas. */
export function KanbanBar({ onAddColumn }: { onAddColumn: () => void }) {
  const { t } = useI18n();
  return (
    <div className="kanban-bar">
      <Button size="compact" onClick={onAddColumn}>
        {t("inspector.addColumn")}
      </Button>
      <span className="muted">{t("canvas.widenHint")}</span>
    </div>
  );
}
