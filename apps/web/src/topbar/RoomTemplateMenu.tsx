import { useEffect, useRef, useState } from "react";
import { TEMPLATE_KEYS, type TemplateKey } from "@remo/model";
import { Button, ConfirmDialog, Popover } from "@remo/ui";
import { useI18n } from "../i18n";
import { TEMPLATE_LABEL_KEY } from "../templateLabels";

/** `add` puts the template beside what is there; `replace` clears the room first. */
export type TemplateMenuMode = "add" | "replace";

/**
 * The room's template list, for both ways a template reaches a room (ADR-015, ADR-361).
 *
 * Replacing destroys everyone's work, so it never runs on a template the person did not
 * name: the same list asks which one, and the confirmation repeats the answer and says
 * what cannot be taken back.
 */
export function RoomTemplateMenu({ mode, writeBlocked, canBackup, onClose, onAdd, onReplace }: {
  mode: TemplateMenuMode | null;
  writeBlocked: boolean;
  /** Only people who can take a backup are sent to take one. */
  canBackup: boolean;
  onClose: () => void;
  onAdd: (key: TemplateKey) => void;
  onReplace: (key: TemplateKey) => void;
}) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<TemplateKey | null>(null);
  return <>
    {mode && <TemplateList key={mode} mode={mode} writeBlocked={writeBlocked} onClose={onClose}
      onPick={(key) => {
        if (mode === "add") onAdd(key);
        else setChosen(key);
        onClose();
      }} />}
    {chosen && (
      <ConfirmDialog
        title={t("board.replaceHeading", { name: t(TEMPLATE_LABEL_KEY[chosen]) })}
        confirmLabel={t("board.replaceAction")}
        onCancel={() => setChosen(null)}
        onConfirm={() => {
          setChosen(null);
          onReplace(chosen);
        }}
      >
        {t("board.replaceConfirm")}{canBackup && ` ${t("board.replaceBackup")}`}
      </ConfirmDialog>
    )}
  </>;
}

function TemplateList({ mode, writeBlocked, onClose, onPick }: {
  mode: TemplateMenuMode;
  writeBlocked: boolean;
  onClose: () => void;
  onPick: (key: TemplateKey) => void;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLSpanElement>(null);
  // Focus goes to the first template and comes back to the opener (ADR-124). Leaving runs
  // before the confirmation mounts, so the dialog hands focus back to the same opener.
  useEffect(() => {
    const opener = document.activeElement;
    anchor.current?.querySelector<HTMLElement>(".rm-popover button")?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <span className="topbar-templates-anchor" ref={anchor}>
      <Popover title={t(mode === "add" ? "board.templates" : "board.replaceTitle")} width={320} onClose={onClose}>
        <p className="muted topbar-hint">
          {t(writeBlocked ? "iam.readOnly" : mode === "add" ? "more.templatesHint" : "board.replaceHint")}
        </p>
        <div className="topbar-template-list">
          {TEMPLATE_KEYS.map((key) => (
            <Button key={key} variant="secondary" size="default" className="topbar-template" icon="template"
              disabled={writeBlocked} onClick={() => onPick(key)}>
              {t(TEMPLATE_LABEL_KEY[key])}
            </Button>
          ))}
        </div>
      </Popover>
    </span>
  );
}
