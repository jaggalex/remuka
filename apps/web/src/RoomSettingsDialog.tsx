import { useEffect, useState, type CSSProperties } from "react";
import { Banner, Button, ConfirmDialog, Dialog, Input, Switch } from "@remo/ui";
import { api, ApiError } from "./api";
import { useI18n } from "./i18n";
import { roomLink } from "./identity";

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
  boardId,
  roomSlug,
  roomTitle,
  versionsEnabled,
  versionCount,
  canManage,
  onToggleVersions,
  onOpenVersions,
  agentSummary,
  onConfigureAgent,
  onDisableAgent,
  onAddressChanged,
  onClose,
  busy = false,
}: {
  open: boolean;
  boardId: string;
  roomSlug: string | null;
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
  /** Re-read the room after the address changed, so links use the new name. */
  onAddressChanged: () => void;
  onClose: () => void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [shownSlug, setShownSlug] = useState(roomSlug ?? "");
  const [editingAddress, setEditingAddress] = useState(false);
  const [draft, setDraft] = useState(roomSlug ?? "");
  const [confirming, setConfirming] = useState(false);
  const [addressBusy, setAddressBusy] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  useEffect(() => {
    setShownSlug(roomSlug ?? "");
  }, [roomSlug]);

  if (!open) return null;

  function beginAddress() {
    setDraft(shownSlug);
    setAddressError(null);
    setSuggestions([]);
    setEditingAddress(true);
  }

  async function saveAddress() {
    setAddressBusy(true);
    setAddressError(null);
    setSuggestions([]);
    try {
      const result = await api.changeAddress(boardId, draft.trim().toLowerCase());
      setShownSlug(result.address.slug);
      setEditingAddress(false);
      setConfirming(false);
      onAddressChanged();
      // The room now lives at the new address; keep the open tab on it instead of
      // leaving an address that 404s on the next reload (ADR-336).
      window.history.replaceState(
        null,
        "",
        `${roomLink(result.address.slug)}${window.location.search}${window.location.hash}`,
      );
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : "";
      const details = failure instanceof ApiError ? failure.details : {};
      const list = Array.isArray(details.suggestions) ? details.suggestions.map(String) : [];
      setSuggestions(list);
      setAddressError(
        code === "ADDRESS_TAKEN"
          ? t("roomSettings.addressTaken")
          : code === "ADDRESS_RESERVED"
            ? t("roomSettings.addressReserved")
            : code === "ADDRESS_CHARS" ||
                code === "ADDRESS_TOO_SHORT" ||
                code === "ADDRESS_TOO_LONG" ||
                code === "ADDRESS_HYPHENS" ||
                code === "ADDRESS_REQUIRED"
              ? t("roomSettings.addressInvalid")
              : t("roomSettings.addressFailed"),
      );
      setConfirming(false);
    } finally {
      setAddressBusy(false);
    }
  }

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

      <section style={sectionStyle} aria-labelledby="room-settings-address">
        <h3 id="room-settings-address" style={sectionTitleStyle}>
          {t("roomSettings.address")}
        </h3>
        <p className="muted" style={{ margin: 0, wordBreak: "break-all" }}>
          {window.location.origin}/r/<strong>{shownSlug || "…"}</strong>
        </p>
        <p className="muted" style={{ margin: 0 }}>
          {t("roomSettings.addressHint")}
        </p>
        {canManage && !editingAddress && (
          <div style={rowStyle}>
            <Button
              variant="secondary"
              size="compact"
              disabled={busy || !shownSlug}
              onClick={beginAddress}
            >
              {t("roomSettings.changeAddress")}
            </Button>
          </div>
        )}
        {canManage && editingAddress && (
          <form
            style={sectionStyle}
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim().toLowerCase() === shownSlug) {
                setEditingAddress(false);
                return;
              }
              setConfirming(true);
            }}
          >
            <Input
              label={t("roomSettings.addressLabel")}
              placeholder={t("roomSettings.addressPlaceholder")}
              value={draft}
              autoComplete="off"
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setAddressError(null);
                setSuggestions([]);
              }}
            />
            {addressError && <Banner tone="danger">{addressError}</Banner>}
            {suggestions.length > 0 && (
              <div style={rowStyle}>
                <span className="muted">{t("roomSettings.addressSuggestions")}</span>
                {suggestions.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={() => {
                      setDraft(value);
                      setAddressError(null);
                      setSuggestions([]);
                    }}
                  >
                    /r/{value}
                  </Button>
                ))}
              </div>
            )}
            <div style={rowStyle}>
              <Button type="submit" variant="primary" size="compact" disabled={addressBusy || !draft.trim()}>
                {t("roomSettings.changeAddress")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="compact"
                onClick={() => {
                  setEditingAddress(false);
                  setAddressError(null);
                  setSuggestions([]);
                }}
              >
                {t("share.cancel")}
              </Button>
            </div>
          </form>
        )}
      </section>

      {confirming && (
        <ConfirmDialog
          title={t("roomSettings.confirmAddress")}
          confirmLabel={t("roomSettings.changeAddress")}
          loading={addressBusy}
          onConfirm={() => void saveAddress()}
          onCancel={() => setConfirming(false)}
        >
          <p className="muted" style={{ margin: 0 }}>
            {t("roomSettings.confirmAddressBody", {
              address: draft.trim().toLowerCase(),
              warning: t("roomSettings.addressWarning"),
            })}
          </p>
        </ConfirmDialog>
      )}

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
