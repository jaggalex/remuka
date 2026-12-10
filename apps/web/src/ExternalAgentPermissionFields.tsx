import { Input } from "@remo/ui";
import { useI18n } from "./i18n";

export type ExternalAgentMode = "append" | "read_append" | "collaborate";

export function validExternalAgentDuration(duration: string): boolean {
  const minutes = Number(duration);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
}

export function ExternalAgentPermissionFields({
  duration, onDuration, disabled,
}: {
  duration: string;
  onDuration: (duration: string) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      <p>{t("externalAgent.consentScope")}</p>
      <p>{t("externalAgent.connectorScope")}</p>
      <Input
        label={t("externalAgent.duration")}
        type="number" min={1} max={1440} required
        value={duration} disabled={disabled}
        onChange={(event) => onDuration(event.target.value)}
      />
    </>
  );
}
