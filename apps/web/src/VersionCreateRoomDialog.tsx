import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Input } from "@remo/ui";
import { useI18n } from "./i18n";
import type { VersionSummary } from "./versionsApi";

/**
 * «Создать комнату из версии» (V6/V6b).
 *
 * The dialog owns the name and the outcome message; the parent owns the request, the
 * idempotency key and the navigation. A failed attempt keeps the typed name.
 */
export function VersionCreateRoomDialog({
  open, roomTitle, teamName, version, busy, failed, onConfirm, onClose,
}: {
  open: boolean;
  roomTitle: string;
  teamName?: string;
  version: VersionSummary | null;
  busy: boolean;
  failed: boolean;
  onConfirm: (name: string) => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const [name, setName] = useState("");

  useEffect(() => {
    if (!open || !version) return;
    setName(`${roomTitle} — ${version.name}`);
    // The suggested name is a starting point, not a choice: ready to type over.
    queueMicrotask(() => {
      const field = document.getElementById("version-room-name") as HTMLInputElement | null;
      field?.focus();
      field?.select();
    });
  }, [open, roomTitle, version]);

  if (!open || !version) return null;
  const when = new Date(version.createdAt).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });

  return (
    <Dialog
      title={t("version.createTitle")}
      description={t("version.createSubtitle", { name: version.name, date: when })}
      size="md"
      dismissable={!busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>{t("version.cancel")}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!name.trim()}
            onClick={() => onConfirm(name.trim())}
          >
            {t("version.createSubmit")}
          </Button>
        </>
      }
    >
      {failed && (
        <Banner tone="danger" title={t("version.createError")}>
          {t("version.createErrorBody")}
        </Banner>
      )}
      <Input
        id="version-room-name"
        label={t("version.roomName")}
        value={name}
        maxLength={120}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
      />
      <ul className="version-create-facts">
        <li>{t("version.createFact1", { team: teamName ?? t("version.createFactTeamFallback") })}</li>
        <li>{t("version.createFact2")}</li>
        <li>{t("version.createFact3")}</li>
        <li>{t("version.createFact4")}</li>
      </ul>
    </Dialog>
  );
}
