import { Button, Select } from "@remo/ui";
import { useEffect, useRef, useState } from "react";
import { api, type OrgSummary } from "../api";
import { ApiError, call } from "../apiCall";
import { AuthDialog } from "../AuthDialog";
import { useI18n } from "../i18n";
import { roomLink } from "../identity";
import { SignUpScreen } from "../SignUpScreen";

interface Props {
  path: string;
  secret: string;
  stepId: string;
  offsetMs?: number;
  requests: Map<string, string>;
  onBack: () => void;
  onDeny: () => void;
}

type Screen = "loading" | "choice" | "login" | "register" | "destination" | "failed";
interface Copy {
  slug: string;
  tourId: string;
  stepId: string;
}

/** Keep the return target in the suspended viewer, never in a login redirect. */
export function GuestCopy({ path, secret, stepId, offsetMs, requests, onBack, onDeny }: Props) {
  const { t } = useI18n();
  const [screen, setScreen] = useState<Screen>("loading");
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [orgId, setOrgId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (screen !== "loading") return;
    let ignore = false;
    api.orgs().then(
      ({ orgs }) => {
        if (ignore) return;
        const available = orgs.filter(
          (org) =>
            org.state === "active" &&
            org.relation === "member" &&
            (!org.capabilities || org.capabilities.includes("board.create")),
        );
        setOrgs(available);
        setOrgId((available.find((org) => org.kind === "personal") ?? available[0])?.id ?? "");
        setScreen("destination");
      },
      (failure) => {
        if (!ignore) setScreen(failure instanceof ApiError && failure.status === 401 ? "choice" : "failed");
      },
    );
    return () => {
      ignore = true;
    };
  }, [screen]);

  const create = async () => {
    if (busy || !orgId) return;
    setBusy(true);
    setError("");
    try {
      const identity = JSON.stringify([orgId, stepId]);
      const requestId = requests.get(identity) ?? crypto.randomUUID();
      requests.set(identity, requestId);
      const copy = await call<Copy>(path + "/copies", {
        method: "POST",
        body: { key: secret, orgId, stepId, requestId },
      });
      if (!mounted.current) return;
      const search = new URLSearchParams({ tour: copy.tourId, step: copy.stepId });
      if (offsetMs !== undefined) search.set("atMs", String(offsetMs));
      location.assign(roomLink(copy.slug) + "?" + search);
    } catch (failure) {
      if (!mounted.current) return;
      setBusy(false);
      if (!(failure instanceof ApiError)) return setError(t("tg.failed"));
      if (failure.status === 404) return onDeny();
      if (failure.status === 401) return setScreen("choice");
      if (failure.status === 402) return setError(t("tg.limit"));
      setError(failure.status === 403 ? t("tg.forbidden") : t("tg.failed"));
    }
  };

  const refresh = () => setScreen("loading");
  if (screen === "login")
    return (
      <AuthDialog
        open
        onSignedIn={refresh}
        onSignUp={() => setScreen("register")}
        onClose={() => setScreen((current) => (current === "login" ? "choice" : current))}
      />
    );
  if (screen === "register")
    return (
      <SignUpScreen
        flow={{ onCreated: refresh, onSignIn: () => setScreen("login"), onBack: () => setScreen("choice") }}
      />
    );
  return (
    <section className="guest-card guest-copy">
      <h1>{t("tg.copy")}</h1>
      {screen === "loading" && <p role="status">{t("tg.loading")}</p>}
      {screen === "choice" && (
        <>
          <p>{t("tg.loginHint")}</p>
          <div className="guest-buttons">
            <Button variant="primary" onClick={() => setScreen("login")}>
              {t("tg.login")}
            </Button>
            <Button onClick={() => setScreen("register")}>{t("tg.register")}</Button>
          </div>
        </>
      )}
      {screen === "failed" && (
        <>
          <p role="alert">{t("tg.failed")}</p>
          <Button onClick={refresh}>{t("tg.retry")}</Button>
        </>
      )}
      {screen === "destination" &&
        (orgs.length ? (
          <>
            <p>{t("tg.hint")}</p>
            <Select
              label={t("tg.org")}
              value={orgId}
              disabled={busy}
              options={orgs.map((org) => ({ value: org.id, label: org.name }))}
              onChange={(event) => {
                setOrgId(event.currentTarget.value);
                setError("");
              }}
            />
            {error && <p role="alert">{error}</p>}
            <Button variant="primary" disabled={busy} onClick={() => void create()}>
              {busy ? t("tg.creating") : t("tg.create")}
            </Button>
          </>
        ) : (
          <p>{t("tg.noOrg")}</p>
        ))}
      <Button variant="ghost" disabled={busy} onClick={onBack}>
        {t("tg.back")}
      </Button>
    </section>
  );
}
