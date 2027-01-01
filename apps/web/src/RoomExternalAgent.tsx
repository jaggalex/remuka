import { useEffect, useRef } from "react";
import { Banner, Button } from "@remo/ui";
import { useRoomGrants } from "./externalAgentGrants";
import { useI18n } from "./i18n";

/** «Внешний агент» in the room settings: the access in force, and the two things to do (ADR-375). */
export function RoomExternalAgent({ boardId, canManage, busy, onConfigure }: {
  boardId: string;
  canManage: boolean;
  busy: boolean;
  onConfigure: () => void;
}) {
  const { t, lang } = useI18n();
  const { state, revoking, revokeFailed, revokeAll, reload } = useRoomGrants(boardId, canManage);
  const actions = useRef<HTMLDivElement>(null);
  const revoked = useRef(false);
  const grants = state.kind === "ready" ? state.grants : [];
  const connected = grants.length > 0;

  // «Отключить» leaves with the access; its focus goes to the button that issues one.
  useEffect(() => {
    if (revoking || !revoked.current) return;
    revoked.current = false;
    if (!connected) actions.current?.querySelector("button")?.focus();
  }, [revoking, connected]);

  if (!canManage) return <p className="muted room-agent-line">{t("roomSettings.agentManagers")}</p>;
  const until = connected
    ? new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" })
        .format(Math.max(...grants.map((grant) => Date.parse(grant.expiresAt))))
    : "";
  return (
    <>
      <p className={connected ? "room-agent-line" : "room-agent-line muted"} role="status">
        {state.kind === "loading" && t("externalAgent.loading")}
        {state.kind === "failed" && t("roomSettings.agentUnknown")}
        {state.kind === "ready" && !connected && t("roomSettings.agentNone")}
        {connected && [
          t("roomSettings.agentConnected"),
          ...(grants.length > 1 ? [t("roomSettings.agentGrants", { n: grants.length })] : []),
          t("externalAgent.expires", { at: until }),
        ].join(" · ")}
      </p>
      <p className="muted room-agent-line">{t("roomSettings.agentHint")}</p>
      {revokeFailed && <Banner tone="danger">{t("roomSettings.disableFailed")}</Banner>}
      <div className="room-agent-actions" ref={actions}>
        {state.kind === "failed" && (
          <Button size="compact" onClick={reload}>{t("externalAgent.retry")}</Button>
        )}
        <Button variant="secondary" size="compact" disabled={busy} onClick={onConfigure}>
          {t("roomSettings.configure")}
        </Button>
        {connected && (
          <Button variant="ghost-danger" size="compact" disabled={busy} aria-busy={revoking || undefined}
            aria-disabled={revoking || undefined}
            onClick={() => { revoked.current = true; void revokeAll(); }}>
            {t("roomSettings.disable")}
          </Button>
        )}
      </div>
    </>
  );
}
