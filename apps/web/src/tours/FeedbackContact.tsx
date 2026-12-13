import { Button, Input } from "@remo/ui";
import { useState } from "react";
import { useI18n } from "../i18n";
import type { useFeedback } from "./useFeedback";

export function FeedbackContact({
  threadId,
  api,
}: {
  threadId: string;
  api: ReturnType<typeof useFeedback>;
}) {
  const { t, lang } = useI18n();
  const [stage, setStage] = useState<"none" | "email" | "code">("none");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const { busy, run, clear } = api;
  const send = () =>
    void run({ action: "contact", threadId, email: email.trim(), locale: lang }, () => {
      setCode("");
      setStage("code");
    });
  if (!api.page?.mailEnabled) return <p>{t("tf.unconfigured")}</p>;
  if (stage === "none")
    return (
      <Button variant="secondary" disabled={busy} onClick={() => setStage("email")}>
        {t("tf.notify")}
      </Button>
    );
  return (
    <section className="tf-contact">
      {stage === "email" ? (
        <>
          <p>{t("tf.contactHint")}</p>
          <Input
            label={t("tf.email")}
            value={email}
            onChange={(e) => {
              clear();
              setEmail(e.target.value);
            }}
            type="email"
            maxLength={254}
            autoComplete="email"
            disabled={busy}
          />
          <Button disabled={busy || !email.trim()} onClick={send}>
            {t("tf.sendCode")}
          </Button>
        </>
      ) : (
        <>
          <Input
            label={t("tf.code")}
            value={code}
            onChange={(e) => {
              clear();
              setCode(e.target.value);
            }}
            hint={t("tf.codeHint")}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            disabled={busy}
          />
          <Button
            variant="primary"
            disabled={busy || !/^\d{6}$/.test(code)}
            onClick={() => void run({ action: "verify", threadId, code })}
          >
            {t("tf.verify")}
          </Button>
          <div className="tf-shortcuts">
            <Button size="compact" disabled={busy} onClick={send}>
              {t("tf.resend")}
            </Button>
            <Button
              size="compact"
              disabled={busy}
              onClick={() => {
                clear();
                setStage("email");
              }}
            >
              {t("tf.change")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
