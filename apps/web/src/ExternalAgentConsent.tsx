import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Input } from "@remo/ui";
import { AuthDialog } from "./AuthDialog";
import { ApiError, call } from "./apiCall";
import {
  ExternalAgentPermissionFields,
  type ExternalAgentMode,
  validExternalAgentDuration,
} from "./ExternalAgentPermissionFields";
import { useI18n, type TranslationKey } from "./i18n";
import { writeClipboard } from "./clipboard";

interface ConsentRequest {
  roomId: string;
  title: string;
  clientName: string;
  redirectUri: string;
  allowedModes: ExternalAgentMode[];
  canIssue: boolean;
  canManage: boolean;
  signedIn: boolean;
  approvalUrl?: string;
  expiresAt: string;
  delegated: boolean;
}

type Decision = "approved" | "denied";

function returnToClient(previous: string, next: string) {
  const endpoint = new URL(previous);
  const redirect = new URL(next);
  if (endpoint.origin !== redirect.origin || endpoint.pathname !== redirect.pathname) {
    throw new Error("OAuth callback changed");
  }
  window.location.replace(redirect.href);
}

function consentError(failure: unknown): TranslationKey {
  if (failure instanceof ApiError) {
    if (failure.status === 403) return "share.forbidden";
    if (failure.status === 402) return "externalAgent.paid";
    if (failure.status === 404 || failure.status === 410) return "externalAgent.consentExpired";
  }
  return "externalAgent.failed";
}

export function ExternalAgentConsent({ requestId }: { requestId: string }) {
  const { t } = useI18n();
  const route = `/room-mcp-oauth/consent/${encodeURIComponent(requestId)}`;
  const [request, setRequest] = useState<ConsentRequest | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [mode, setMode] = useState<ExternalAgentMode>("append");
  const [duration, setDuration] = useState("60");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [delegatedDecision, setDelegatedDecision] = useState<Decision | null>(null);

  useEffect(() => {
    if (!loading) return;
    let active = true;
    void call<ConsentRequest>(route).then((body) => {
      if (!active) return;
      setRequest(body);
      setMode(body.allowedModes.includes("append") ? "append" : "read_append");
      setNeedsSignIn(!body.signedIn);
    }).catch((failure: unknown) => {
      if (!active) return;
      if (failure instanceof ApiError && failure.status === 401) {
        setNeedsSignIn(true);
        setSignInOpen(true);
      } else {
        setError(consentError(failure));
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [loading, route]);

  useEffect(() => {
    if (!request || request.delegated || !request.approvalUrl || sending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await call<{ status: "pending" | Decision; redirectUri?: string }>(
          `/room-mcp-oauth/result/${encodeURIComponent(requestId)}`,
        );
        if (!active) return;
        if (result.status !== "pending" && result.redirectUri) {
          returnToClient(request.redirectUri, result.redirectUri);
          return;
        }
      } catch (failure) {
        if (active && failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status)) {
          setError(consentError(failure));
          return;
        }
      }
      if (!active) return;
      if (Date.parse(request.expiresAt) <= Date.now()) {
        setError("externalAgent.consentExpired");
        return;
      }
      timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [request, requestId, sending]);

  async function respond(decision: "allow" | "deny") {
    if (!request || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await call<{ redirectUri?: string; status?: Decision }>(route, {
        method: "POST",
        body: { decision, mode, expiresInMinutes: Number(duration) },
      });
      if (request.delegated && result.status) {
        setDelegatedDecision(result.status);
        setSending(false);
      } else if (result.redirectUri) {
        returnToClient(request.redirectUri, result.redirectUri);
      } else {
        throw new Error("OAuth callback is unavailable");
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        setNeedsSignIn(true);
        setSignInOpen(true);
      } else {
        setError(consentError(failure));
      }
      setSending(false);
    }
  }

  if (signInOpen) {
    return <AuthDialog open onClose={() => setSignInOpen(false)} onSignedIn={() => {
      setNeedsSignIn(false);
      setError(null);
      setLoading(true);
    }} notice={t("externalAgent.consentSignIn")} />;
  }

  const canDecide = request?.canManage === true && !needsSignIn && !delegatedDecision;
  const approvalUrl = request?.approvalUrl && new URL(request.approvalUrl, window.location.origin);
  const approvalLink = approvalUrl && approvalUrl.origin === window.location.origin ? approvalUrl.href : null;

  return (
    <Dialog
      title={t("externalAgent.consentTitle")}
      footer={canDecide && request ? <>
        <Button onClick={() => void respond("deny")} disabled={sending}>{t("externalAgent.deny")}</Button>
        <Button
          variant="primary"
          onClick={() => void respond("allow")}
          disabled={sending || !request.canIssue || !request.allowedModes.includes(mode) || !validExternalAgentDuration(duration)}
        >{t("externalAgent.allow")}</Button>
      </> : undefined}
    >
      <div className="external-agent-content">
        {loading && <p role="status">{t("externalAgent.loading")}</p>}
        {error && <Banner tone="danger">{t(error)}</Banner>}
        {needsSignIn && (
          <div>
            <p>{t("externalAgent.consentSignIn")}</p>
            <Button onClick={() => setSignInOpen(true)}>{t("auth.login")}</Button>
          </div>
        )}
        {delegatedDecision && (
          <Banner tone="info">{t(delegatedDecision === "approved" ? "externalAgent.delegatedApproved" : "externalAgent.delegatedDenied")}</Banner>
        )}
        {request && !delegatedDecision && (
          <>
            <p>{t("externalAgent.consentRoom", { room: request.title || t("board.untitled") })}</p>
            <p>{t("externalAgent.consentClient", { name: request.clientName })}</p>
            <p>{t("externalAgent.consentReturn", { origin: new URL(request.redirectUri).origin })}</p>
            {canDecide && request.canIssue && <>
              <ExternalAgentPermissionFields
                modes={request.allowedModes} mode={mode} onMode={setMode}
                duration={duration} onDuration={setDuration} disabled={sending}
              />
              <p>{t("externalAgent.consentScope")}</p>
            </>}
            {canDecide && !request.canIssue && <Banner tone="info">{t("externalAgent.paid")}</Banner>}
            {request.delegated && request.signedIn && !request.canManage && (
              <Banner tone="danger">{t("externalAgent.managerRequired")}</Banner>
            )}
            {approvalLink && (
              <section className="external-agent-content">
                <p>{t("externalAgent.approvalPending")}</p>
                <Input
                  label={t("externalAgent.approvalLink")}
                  readOnly value={approvalLink} onFocus={(event) => event.target.select()}
                />
                <div><Button onClick={async () => setCopied(await writeClipboard(approvalLink))}>
                  {t(copied ? "agents.copied" : "externalAgent.copyApprovalLink")}
                </Button></div>
              </section>
            )}
          </>
        )}
        {!request && !loading && !needsSignIn && <a href="/">{t("board.allBoards")}</a>}
      </div>
    </Dialog>
  );
}
