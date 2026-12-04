import { Input, Select } from "@remo/ui";
import { useI18n } from "./i18n";

export type ExternalAgentMode = "append" | "read_append";
export const EXTERNAL_AGENT_MODES: readonly ExternalAgentMode[] = ["append", "read_append"];

export function validExternalAgentDuration(duration: string): boolean {
  const minutes = Number(duration);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
}

export function ExternalAgentPermissionFields({
  modes, mode, onMode, duration, onDuration, disabled,
}: {
  modes: readonly ExternalAgentMode[];
  mode: ExternalAgentMode;
  onMode: (mode: ExternalAgentMode) => void;
  duration: string;
  onDuration: (duration: string) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      <Select
        label={t("externalAgent.mode")}
        value={mode}
        options={modes.map((value) => ({
          value,
          label: t(value === "append" ? "externalAgent.append" : "externalAgent.readAppend"),
        }))}
        disabled={disabled}
        onChange={(event) => onMode(event.target.value === "read_append" ? "read_append" : "append")}
      />
      <Input
        label={t("externalAgent.duration")}
        type="number" min={1} max={1440} required
        value={duration} disabled={disabled}
        onChange={(event) => onDuration(event.target.value)}
      />
    </>
  );
}
