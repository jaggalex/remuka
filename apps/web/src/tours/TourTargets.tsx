import { useState } from "react";
import { slideLabel, type BoardDocument } from "@remo/doc";
import { tableSpanAt, type Widget } from "@remo/model";
import { Button, Select } from "@remo/ui";
import { useI18n } from "../i18n";
import type { TourTarget } from "../tourTypes";

export function useTargetLabels(board: BoardDocument) {
  const { t, typeName } = useI18n();
  function widgetName(widget: Widget) {
    const name = slideLabel(widget);
    return name === widget.id ? typeName(widget.type) : name;
  }
  function targetName(target: TourTarget) {
    if (target.kind === "overview") return t("ta.overview");
    if (target.kind === "rect") return t("ta.rect") + " · " + Math.round(target.w) + " × " + Math.round(target.h);
    const widget = board.readWidget(target.kind === "widget" ? target.widgetId : target.frameId);
    if (!widget) return t("ta.missing");
    if (target.kind === "widget" || !widget.layout) return widgetName(widget);
    const { rows, columns } = widget.layout;
    const r = rows.findIndex(row => row.id === target.rowId);
    const c = columns.findIndex(col => col.id === target.columnId);
    if (r < 0 || c < 0) return t("ta.missing");
    return [widgetName(widget), rows[r]!.title || r + 1, columns[c]!.title || c + 1].join(" · ");
  }
  return { targetName, widgetName };
}

interface TargetPickerProps {
  board: BoardDocument;
  selection: TourTarget | null;
  viewportTarget: TourTarget;
  widgets: Widget[];
  selectedIds: readonly string[];
  replacing: number | null;
  onCancel: () => void;
  onChoose: (target: TourTarget) => void;
}

export function TourTargets({
  board, widgets, selection, viewportTarget, selectedIds, replacing, onCancel, onChoose,
}: TargetPickerProps) {
  const { t } = useI18n();
  const { widgetName, targetName } = useTargetLabels(board);
  const [picked, setPicked] = useState({ frame: "", row: "", col: "" });
  const tables = widgets.filter(widget => widget.type === "frame" && widget.layout?.active !== false
    && widget.layout?.rows.length && widget.layout.columns.length);
  const frame = tables.find(widget => widget.id === picked.frame)
    ?? tables.find(widget => selectedIds.includes(widget.id)) ?? tables[0];
  const layout = frame?.layout;
  const row = layout?.rows.find(axis => axis.id === picked.row) ?? layout?.rows[0];
  const col = layout?.columns.find(axis => axis.id === picked.col) ?? layout?.columns[0];
  const axes = (items: {title:string; id:string}[]) => items.map((item, i) => ({
    value: item.id, label: item.title || String(i + 1),
  }));
  return (
    <div className="ta-targets">
      <div className="ta-strip">
        <strong>{replacing ? t("ta.replacing", { n: replacing }) : t("ta.add")}</strong>
        {replacing && <Button size="compact" variant="ghost" onClick={onCancel}>{t("ta.cancel")}</Button>}
      </div>
      <div className="ta-grid">
        <Button size="compact" icon="fit" aria-label={t(replacing ? "ta.replaceOverview" : "ta.addOverview")}
          onClick={() => onChoose({ kind: "overview" })}>{t("ta.overview")}</Button>
        <Button size="compact" icon="cursor" aria-label={t(replacing ? "ta.replaceSelection" : "ta.addSelection")}
          title={selection ? targetName(selection) : t("ta.addHelp")} disabled={!selection}
          onClick={() => selection && onChoose(selection)}>{t("ta.selection")}</Button>
        <Button size="compact" icon="frame" aria-label={t(replacing ? "ta.replaceView" : "ta.addView")}
          onClick={() => onChoose(viewportTarget)}>{t("ta.rect")}</Button>
        {frame && layout && row && col && (
          <Button size="compact" icon="table" aria-label={t(replacing ? "ta.replaceCell" : "ta.addCell")}
            onClick={() => {
              const span = tableSpanAt(layout, row.id, col.id);
              onChoose({ kind: "cell", frameId: frame.id, rowId: span?.rowId ?? row.id, columnId: span?.columnId ?? col.id });
            }}>{t("ta.cell")}</Button>
        )}
      </div>
      {frame && layout && row && col && (
        <div className="ta-axes">
          <Select size="compact" label={t("ta.table")} options={tables.map((item, i) => ({
            value: item.id, label: (i + 1) + " · " + widgetName(item),
          }))} value={frame.id} onChange={e => setPicked({ frame: e.target.value, row: "", col: "" })}/>
          <Select size="compact" label={t("ta.row")} options={axes(layout.rows)} value={row.id}
            onChange={e => setPicked({ ...picked, frame: frame.id, row: e.target.value })} />
          <Select size="compact" label={t("ta.col")} options={axes(layout.columns)} value={col.id}
            onChange={e => setPicked({ ...picked, frame: frame.id, col: e.target.value })} />
        </div>
      )}
    </div>
  );
}
