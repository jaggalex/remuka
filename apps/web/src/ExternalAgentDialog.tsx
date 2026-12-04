import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Input, Textarea } from "@remo/ui";
import skillUrl from "../../../skills/remuka-mcp/SKILL.md?url";
import { ApiError, call } from "./apiCall";
import { writeClipboard } from "./clipboard";
import { useI18n } from "./i18n";
import {
  EXTERNAL_AGENT_MODES,
  ExternalAgentPermissionFields,
  type ExternalAgentMode,
  validExternalAgentDuration,
} from "./ExternalAgentPermissionFields";

interface RoomGrant {
  id: string;
  mode: ExternalAgentMode;
  expiresAt: string;
  revokedAt: string | null;
}

function clientConfig(secret: string) {
  return JSON.stringify({
    mcpServers: {
      remuka: {
        command: "node",
        args: ["/path/to/remuka/scripts/mcp-server.mjs"],
        env: {
          REMO_API_URL: new URL("/api", window.location.origin).href,
          REMO_ROOM_TOKEN: secret,
        },
      },
    },
  }, null, 2);
}

export function ExternalAgentDialog({ boardId, onClose, onSeePlans }: {
  boardId: string;
  onClose: () => void;
  onSeePlans: () => void;
}) {
  const { t, lang } = useI18n();
  const route = `/boards/${encodeURIComponent(boardId)}/external-agent-grants`;
  const [grants, setGrants] = useState<RoomGrant[] | null>(null);
  const [canIssue, setCanIssue] = useState(false);
  const [requiresUpgrade, setRequiresUpgrade] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null);
  const [mode, setMode] = useState<ExternalAgentMode>("append");
  const [duration, setDuration] = useState("60");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<"externalAgent.failed" | "share.forbidden" | null>(null);
  const [issued, setIssued] = useState<{ id: string; secret: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copiedItem, setCopiedItem] = useState<"url" | "example" | null>(null);
  const example = t("externalAgent.example");

  useEffect(() => {
    if (!loading) return;
    let active = true;
    void call<{ grants: RoomGrant[]; canIssue: boolean; requiresUpgrade: boolean; remoteUrl: string | null }>(route)
      .then((result) => {
        if (active) {
          setGrants(result.grants);
          setCanIssue(result.canIssue);
          setRequiresUpgrade(result.requiresUpgrade);
          setRemoteUrl(result.remoteUrl);
        }
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof ApiError && failure.status === 403 ? "share.forbidden" : "externalAgent.failed");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [route, loading]);

  const change = async (action: string, operation: () => Promise<void>) => {
    if (pending) return;
    setPending(action);
    setError(null);
    try {
      await operation();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 402) {
        setCanIssue(false);
        setRequiresUpgrade(true);
      }
      else setError(failure instanceof ApiError && failure.status === 403 ? "share.forbidden" : "externalAgent.failed");
    } finally {
      setPending(null);
    }
  };
  const issue = () => change("issue", async () => {
    const { grant, secret } = await call<{ grant: RoomGrant; secret: string }>(route, {
      method: "POST",
      body: { mode, expiresInMinutes: Number(duration) },
    });
    setGrants((current) => [grant, ...(current ?? [])]);
    setIssued({ id: grant.id, secret });
    setRevealed(false);
    setCopied(false);
    setCopyFailed(false);
  });
  const revoke = (id: string) => change(id, async () => {
    await call(`${route}/${encodeURIComponent(id)}`, { method: "DELETE" });
    setGrants((current) => current?.filter((grant) => grant.id !== id) ?? []);
    if (issued?.id === id) setIssued(null);
  });

  const validDuration = validExternalAgentDuration(duration);
  const visibleGrants = grants?.filter((grant) => !grant.revokedAt && Date.parse(grant.expiresAt) > Date.now());
  const formatDate = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });

  return (
    <Dialog
      title={t("externalAgent.title")}
      description={t("externalAgent.description")}
      onClose={onClose}
      dismissable={!pending}
      footer={<Button variant="secondary" disabled={Boolean(pending)} onClick={onClose}>{t("agents.plan.close")}</Button>}
    >
      <div className="external-agent-content">
        {error && <Banner tone="danger">{t(error)}</Banner>}
        {loading && <p role="status">{t("externalAgent.loading")}</p>}
        {!loading && !grants && (
          <div>
            <Button onClick={() => { setError(null); setLoading(true); }}>
              {t("externalAgent.retry")}
            </Button>
          </div>
        )}
        {grants && !canIssue && (
          <section className="external-agent-content">
            <Banner tone="info">{t(requiresUpgrade ? "externalAgent.paid" : "externalAgent.frozen")}</Banner>
            {requiresUpgrade && <div><Button onClick={onSeePlans}>{t("billing.seePlans")}</Button></div>}
          </section>
        )}
        {canIssue && remoteUrl && (
          <section className="external-agent-content">
            <Input readOnly label={t("externalAgent.url")} value={remoteUrl} onFocus={(event) => event.target.select()} />
            <div><Button variant="primary" onClick={async () => {
              const copied = await writeClipboard(remoteUrl);
              setCopiedItem(copied ? "url" : null);
            }}>{t(copiedItem === "url" ? "agents.copied" : "externalAgent.copyUrl")}</Button></div>
            <p className="muted">{t("externalAgent.remoteInstructions")}</p>
          </section>
        )}
        {canIssue && !remoteUrl && <Banner tone="info">{t("externalAgent.remoteUnavailable")}</Banner>}
        <section className="external-agent-content">
          <a href={skillUrl} download="SKILL.md">{t("externalAgent.downloadSkill")}</a>
          <details>
            <summary>{t("externalAgent.exampleTitle")}</summary>
            <p>{example}</p>
            <Button onClick={async () => {
              const copied = await writeClipboard(example);
              setCopiedItem(copied ? "example" : null);
            }}>{t(copiedItem === "example" ? "agents.copied" : "externalAgent.copyExample")}</Button>
          </details>
        </section>
        {canIssue ? (
          <details>
            <summary>{t("externalAgent.local")}</summary>
            <div className="external-agent-content">
              <form className="external-agent-content" onSubmit={(event) => {
                event.preventDefault();
                if (validDuration) void issue();
              }}>
                <ExternalAgentPermissionFields
                  modes={EXTERNAL_AGENT_MODES} mode={mode} onMode={setMode}
                  duration={duration} onDuration={setDuration} disabled={Boolean(pending)}
                />
                <div>
                  <Button type="submit" variant="primary" loading={pending === "issue"} disabled={Boolean(pending) || !validDuration}>
                    {t("externalAgent.issue")}
                  </Button>
                </div>
              </form>
              {issued && (
                <section className="external-agent-content">
                  <Banner tone="info">{t("externalAgent.once")}</Banner>
                  <Textarea
                    label={t("externalAgent.config")}
                    hint={t("externalAgent.path")}
                    readOnly
                    rows={8}
                    value={clientConfig(revealed ? issued.secret : "••••••••")}
                  />
                  <div className="external-agent-actions">
                    <Button onClick={async () => {
                      const success = await writeClipboard(clientConfig(issued.secret));
                      setCopied(success);
                      setCopyFailed(!success);
                    }}>{t(copied ? "agents.copied" : "externalAgent.copy")}</Button>
                    <Button onClick={() => setRevealed((value) => !value)}>
                      {t(revealed ? "externalAgent.hideSecret" : "externalAgent.showSecret")}
                    </Button>
                  </div>
                  {copyFailed && <Banner tone="info">{t("agents.copyManually")}</Banner>}
                </section>
              )}
            </div>
          </details>
        ) : null}
        {visibleGrants && (
          <section className="external-agent-content" aria-label={t("externalAgent.active")}>
            <strong>{t("externalAgent.active")}</strong>
            {visibleGrants.length === 0 && <p className="muted">{t("externalAgent.empty")}</p>}
            {visibleGrants.length > 0 && (
              <ul className="external-agent-grants">
                {visibleGrants.map((grant) => (
                  <li key={grant.id} className="external-agent-grant">
                    <span>
                      {t(grant.mode === "append" ? "externalAgent.append" : "externalAgent.readAppend")}
                      <br />
                      <span className="muted">{t("externalAgent.expires", { at: formatDate.format(new Date(grant.expiresAt)) })}</span>
                    </span>
                    <Button disabled={Boolean(pending)} loading={pending === grant.id} onClick={() => void revoke(grant.id)}>
                      {t("externalAgent.revoke")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
