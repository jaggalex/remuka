import type { CSSProperties } from "react";
import { Button, Dialog, Switch } from "@remo/ui";
import { useI18n } from "./i18n";

const sectionStyle: CSSProperties = { display: "grid", gap: "var(--space-2)" };
const sectionTitleStyle: CSSProperties = {
  margin: 0,
  font: "var(--type-label)",
  color: "var(--text-secondary)",
};
const rowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: "var(--space-2)",
};
const agentActionsStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-2)" };

/**
 * Room-level settings (ADR-333).
 *
 * Two sections and nothing else: versions and the external agent. The switch applies at
 * once — there is no Save for the room, only «Готово» to close. What is personal to this
 * browser stays in «Мои настройки холста» (`SettingsPanel`).
 */
export function RoomSettingsDialog({
  open,
  roomTitle,
  versionsEnabled,
  versionCount,
  canManage,
  onToggleVersions,
  onOpenVersions,
  agentSummary,
  onConfigureAgent,
  onDisableAgent,
  onClose,
  busy = false,
}: {
  open: boolean;
  roomTitle: string;
  versionsEnabled: boolean;
  versionCount: number;
  canManage: boolean;
  onToggleVersions: (enabled: boolean) => void;
  onOpenVersions: () => void;
  /** A connected agent's name and scope, or `null` when none is connected. */
  agentSummary: string | null;
  onConfigureAgent: () => void;
  onDisableAgent: () => void;
  onClose: () => void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  if (!open) return null;

  return (
    <Dialog
      title={t("roomSettings.title")}
      description={roomTitle}
      size="md"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("roomSettings.done")}
        </Button>
      }
    >
      <section style={sectionStyle} aria-labelledby="room-settings-versions">
        <h3 id="room-settings-versions" style={sectionTitleStyle}>
          {t("roomSettings.versions")}
        </h3>
        <Switch
          label={t("roomSettings.versionsSwitch")}
          checked={versionsEnabled}
          disabled={!canManage || busy}
          onChange={(event) => onToggleVersions(event.currentTarget.checked)}
        />
        <p className="muted" style={{ margin: 0 }}>
          {t("roomSettings.versionsHint")}
        </p>
        <div style={rowStyle}>
          <Button variant="secondary" size="compact" onClick={onOpenVersions}>
            {t("roomSettings.openVersions")}
          </Button>
          <span className="muted">{t("roomSettings.count", { n: versionCount })}</span>
        </div>
      </section>

      <hr className="rm-sep" style={{ margin: 0 }} />

      <section style={sectionStyle} aria-labelledby="room-settings-agent">
        <h3 id="room-settings-agent" style={sectionTitleStyle}>
          {t("roomSettings.agent")}
        </h3>
        <p
          style={{
            margin: 0,
            font: "var(--type-body)",
            color: agentSummary ? "var(--text-primary)" : "var(--text-secondary)",
          }}
        >
          {agentSummary ?? t("roomSettings.agentNone")}
        </p>
        <p className="muted" style={{ margin: 0 }}>
          {t("roomSettings.agentHint")}
        </p>
        {canManage && (
          <div style={agentActionsStyle}>
            <Button variant="secondary" size="compact" disabled={busy} onClick={onConfigureAgent}>
              {t("roomSettings.configure")}
            </Button>
            {agentSummary && (
              <Button variant="ghost-danger" size="compact" disabled={busy} onClick={onDisableAgent}>
                {t("roomSettings.disable")}
              </Button>
            )}
          </div>
        )}
      </section>

      <hr className="rm-sep" style={{ margin: 0 }} />

      <p className="muted" style={{ margin: 0 }}>
        {t("roomSettings.footnote")}
      </p>
    </Dialog>
  );
}
