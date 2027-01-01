import { useEffect, useRef, type RefObject } from "react";
import { Button } from "@remo/ui";
import { useI18n } from "./i18n";

/**
 * The restore section of the export window (ADR-071).
 *
 * Its buttons replace one another, so each hands focus to the one that takes its place;
 * focus left on the page would also take Esc away from the window (ADR-375).
 */
export function ExportImport({ section, pending, busy, blocked, error, onFile, onCancel, onConfirm }: {
  section: RefObject<HTMLDetailsElement>;
  pending: { filename: string; objects: number; tours: boolean } | null;
  busy: boolean;
  /** An export is running: a restore waits for it. */
  blocked: boolean;
  error: string | null;
  onFile: (file: File) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const fileInput = useRef<HTMLInputElement | null>(null);
  const choosing = pending === null;
  const shown = useRef(choosing);
  useEffect(() => {
    if (shown.current === choosing) return;
    shown.current = choosing;
    // The first button is «Выбрать файл», or the safe one of the two that replace it.
    section.current?.querySelector("button")?.focus();
  }, [choosing, section]);

  return (
    <details className="export-import" ref={section}>
      <summary>{t("export.importTitle")} <span aria-hidden="true">›</span></summary>
      <div className="export-restore-content">
        <p className="muted">{t("export.importHint")}</p>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onFile(file);
          }}
        />
        {!pending ? (
          <Button onClick={() => fileInput.current?.click()} disabled={busy || blocked}>
            {t("export.importChoose")}
          </Button>
        ) : (
          <div className="export-import-confirm">
            <p className="auth-error" role="alert">
              {t("export.importConfirm", { name: pending.filename, count: pending.objects })}{" "}
              {t(pending.tours ? "export.replaceTours" : "export.keepTours")}
            </p>
            <div className="export-actions">
              <Button onClick={onCancel} disabled={busy}>{t("export.cancel")}</Button>
              <Button
                variant="danger"
                className={busy ? "is-disabled" : undefined}
                aria-disabled={busy || undefined}
                aria-busy={busy || undefined}
                onClick={() => { if (!busy) onConfirm(); }}
              >
                {t("export.importReplace")}
              </Button>
            </div>
          </div>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
      </div>
    </details>
  );
}
