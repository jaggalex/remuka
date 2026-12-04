import { Banner, Button, Dialog } from "@remo/ui";
import { useI18n } from "./i18n";

/**
 * «Экспорт…» for a saved version (V5).
 *
 * A version exports the same picture as the room, without a backup: the snapshot is not a
 * room and has no import path. PNG and PDF follow the plan's existing export right.
 */
export function VersionExportDialog({
  open, busy, failed, onExport, onClose,
}: {
  open: boolean;
  busy: "png" | "pdf" | null;
  failed: boolean;
  onExport: (format: "png" | "pdf") => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <Dialog
      title={t("version.exportTitle")}
      description={t("version.exportBody")}
      size="sm"
      dismissable={!busy}
      onClose={onClose}
      footer={<Button variant="secondary" disabled={Boolean(busy)} onClick={onClose}>{t("version.cancel")}</Button>}
    >
      {failed && <Banner tone="danger">{t("version.exportError")}</Banner>}
      <div className="version-export-actions">
        <Button variant="primary" loading={busy === "png"} disabled={Boolean(busy)} onClick={() => onExport("png")}>
          {t("export.download.png")}
        </Button>
        <Button variant="secondary" loading={busy === "pdf"} disabled={Boolean(busy)} onClick={() => onExport("pdf")}>
          {t("export.download.pdf")}
        </Button>
      </div>
    </Dialog>
  );
}
