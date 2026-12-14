import { VisualSample } from "../StickerVisualButton";
import { Badge, Button, Checkbox, ConfirmDialog, IconButton, Input, Select } from "@remo/ui";
import { useEffect, useRef, useState } from "react";
import { ApiError, call } from "../apiCall";
import { writeClipboard } from "../clipboard";
import { useI18n, type TranslationKey } from "../i18n";
import type { Tour } from "../tourTypes";
import type { GuestSnapshot } from "./GuestCanvas";
import { GuestPreview } from "./GuestCanvas";

interface Active {
  title: string;
  publicationId: string;
  tourId: string;
  allowCopy: boolean;
  allowFeedback: boolean;
  expiresAt: string;
}
interface Settings {
  enabled: boolean;
  canShare: boolean;
  canSetPolicy: boolean;
  orgName: string;
  publications: Active[];
}
interface Prepared {
  omitted?: number;
  publicationId: string;
  expiresAt: string;
  allowCopy: boolean;
  allowFeedback: boolean;
  snapshot: GuestSnapshot;
  hash: string;
}
interface Props {
  hasFrames: boolean;
  boardId: string;
  canPublish: boolean;
  tours: Tour[];
  initialId: string;
  onClose: () => void;
}

const errors: Record<string, TranslationKey> = {
  TOUR_PUBLIC_ACCENT: "pub.accent",
  TOUR_REVIEW_REQUIRED: "pub.reviewStep",
  TOUR_TIMING_DISABLED: "pub.disabledTiming",
  TOUR_VISUAL_UNSUPPORTED: "pub.visualUnsupported",
  TOUR_UNSUPPORTED: "pub.unsupported",
  TOUR_TARGET_MISSING: "pub.missing",
  TOUR_EMPTY: "pub.empty",
  TOUR_SIZE: "pub.large",
  TOUR_CONFLICT: "pub.conflict",
  PUBLICATION_DISABLED: "pub.denied",
  FORBIDDEN: "pub.denied",
  RESOURCE_NOT_AVAILABLE: "pub.conflict",
};

function PublicLink({ release, secret }: { release: Prepared; secret: string }) {
  const { t } = useI18n();
  const [step, setStep] = useState("");
  const [copied, setCopied] = useState<boolean | null>(null);
  const url = new URL("/", location.origin);
  url.searchParams.set("watch", release.publicationId);
  url.hash = new URLSearchParams({ key: secret, ...(step ? { step } : {}) }).toString();
  const tour = release.snapshot.tour;
  return (
    <>
      <Badge tone="success" icon="check">
        {t("pub.ready")}
      </Badge>
      <Select
        label={t("pub.select")}
        value={step}
        onChange={(e) => {
          setStep(e.target.value);
          setCopied(null);
        }}
        options={[
          { value: "", label: t("pub.cover") },
          ...tour.order.map((id, i) => ({
            value: id,
            label: [t("pub.step", { number: i + 1 }), tour.byId[id]!.title].filter(Boolean).join(" · "),
          })),
        ]}
      />
      <Input label={t("pub.link")} value={url.href} readOnly onFocus={(e) => e.target.select()} />
      <Button
        icon="link"
        variant="primary"
        onClick={async () => {
          try {
            setCopied(await writeClipboard(url.href));
          } catch {
            setCopied(false);
          }
        }}
      >
        {t(copied ? "pub.copied" : "pub.copyLink")}
      </Button>
      <p role="status">{t(copied === false ? "pub.manual" : "pub.keyHint")}</p>
    </>
  );
}

export function Publisher({ hasFrames, boardId, canPublish, tours, initialId, onClose }: Props) {
  const { t, lang } = useI18n();
  const path = "/boards/" + encodeURIComponent(boardId) + "/publications";
  const [settings, setSettings] = useState<Settings>();
  const [days, setDays] = useState("7");
  const [allowFeedback, setAllowFeedback] = useState(false);
  const [includeFrameContents, setIncludeFrameContents] = useState(false);
  const [allowCopy, setAllowCopy] = useState(false);
  const [prepared, setPrepared] = useState<Prepared>();
  const [checked, setChecked] = useState(false);
  const [view, setView] = useState<{ startId?: string; startOffsetMs?: number }>();
  const [seen, setSeen] = useState<string[]>([]);
  const needsPreview = prepared?.snapshot.tour.order.some(id =>
    prepared.snapshot.tour.byId[id]!.accents?.some(a => a.anchor?.kind === "region" && !seen.includes(a.id)),
  );
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Active | "enable" | "disable">();
  const [message, setMessage] = useState("");
  const [revoked, setRevoked] = useState(false);
  const request = useRef<{ input: string; requestId: string }>();
  const root = useRef<HTMLElement>(null);
  const tour = tours.find((item) => item.tourId === initialId);
  const active = settings?.publications.find((p) => p.tourId === initialId);
  const date = (value: string) =>
    t("pub.until", {
      date: new Date(value).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }),
    });
  const back = () => {
    if (busy) return;
    if (prepared && !secret) {
      setPrepared(undefined);
      setChecked(false);
      setMessage("");
    } else onClose();
  };
  useEffect(() => {
    let live = true;
    call<Settings>(path).then(
      (data) => {
        if (live) setSettings(data);
      },
      () => {
        if (live) setMessage(t("pub.error"));
      },
    );
    return () => {
      live = false;
    };
  }, [path, t]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || view || confirm || !root.current?.getClientRects().length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      back();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setMessage("");
    setBusy(true);
    setConfirm(undefined);
    setRevoked(false);
    try {
      await action();
    } catch (error) {
      const api = error instanceof ApiError ? error : null;
      const index = tour?.order.indexOf(String(api?.details.stepId)) ?? -1;
      const label = index >= 0 ? t("pub.step", { number: index + 1 }) + ". " : "";
      setMessage(label + t(errors[api?.code ?? ""] ?? "pub.error"));
      if (api?.status === 409 || api?.status === 403) {
        setPrepared(undefined);
        setChecked(false);
      }
    } finally {
      setBusy(false);
    }
  }
  async function command<T>(body: object) {
    const input = JSON.stringify(body);
    if (request.current?.input !== input) request.current = { input, requestId: crypto.randomUUID() };
    const result = await call<T>(path, {
      method: "POST",
      headers: { "x-remo-tour-schema": "2" },
      body: { ...body, requestId: request.current.requestId },
    });
    request.current = undefined;
    return result;
  }
  function confirmAction() {
    if (!confirm || !settings) return;
    void run(async () => {
      if (typeof confirm === "string") {
        const { enabled } = await command<{ enabled: boolean }>({
          action: "policy",
          enabled: confirm === "enable",
        });
        setSettings({ ...settings, enabled, publications: enabled ? settings.publications : [] });
      } else {
        await command({ action: "revoke", publicationId: confirm.publicationId });
        setSettings({
          ...settings,
          publications: settings.publications.filter((p) => p.publicationId !== confirm.publicationId),
        });
        setPrepared(undefined);
        setSecret("");
        setChecked(false);
        setRevoked(true);
      }
    });
  }
  const prepare = () =>
    void run(async () => {
      if (!tour) return;
      const result = await command<Prepared>({
        action: "prepare",
        tourId: tour.tourId,
        revision: tour.revision,
        days: Number(days),
        ...(hasFrames && includeFrameContents ? { includeFrameContents: true } : {}),
        allowCopy,
        allowFeedback,
      });
      setSeen([]);
      setPrepared(result);
      setChecked(false);
    });
  const activate = () =>
    void run(async () => {
      if (!prepared || !tour || !settings || !checked || needsPreview) return;
      const result = await command<{ publicationId: string; key: string }>({
        action: "activate",
        publicationId: prepared.publicationId,
        hash: prepared.hash,
      });
      setSecret(result.key);
      const next = {
        title: prepared.snapshot.tour.title,
        tourId: tour.tourId,
        publicationId: result.publicationId,
        expiresAt: prepared.expiresAt,
        allowCopy: prepared.allowCopy,
        allowFeedback: prepared.allowFeedback,
      };
      setSettings({
        ...settings,
        publications: [next, ...settings.publications.filter((p) => p.tourId !== tour.tourId)],
      });
    });
  const org = settings?.orgName ?? "";
  const listed = initialId ? (active ? [active] : []) : (settings?.publications ?? []);
  return (
    <aside ref={root} className="tour-editor tour-publish" aria-label={t("pub.manage")}>
      <header className="ta-strip ta-head">
        <IconButton
          icon="chevron-left"
          size="compact"
          label={t(prepared && !secret ? "pub.settings" : "pub.back")}
          onClick={back}
        />
        <h2>{t("pub.manage")}</h2>
        <IconButton icon="close" size="compact" disabled={busy} label={t("tour.dismiss")} onClick={onClose} />
      </header>
      <div key={secret ? "ready" : (prepared?.publicationId ?? "settings")} className="ta-scroll">
        {tour && <h3>{tour.title}</h3>}
        {!settings && !message && <p>{t("pub.loading")}</p>}
        {settings && !settings.canShare && <p>{t("pub.blocked")}</p>}
        {settings?.canShare && !settings.enabled && (
          <section>
            <strong>{t("pub.off", { org })}</strong>
            <p>{t(settings.canSetPolicy ? "pub.policy" : "pub.owner")}</p>
            {settings.canSetPolicy && (
              <Button variant="primary" disabled={busy} onClick={() => setConfirm("enable")}>
                {t("pub.enable")}
              </Button>
            )}
          </section>
        )}
        {revoked && <p role="status">{t("pub.revoked")}</p>}
        {prepared && secret && (
          <section>
            <PublicLink release={prepared} secret={secret} />
          </section>
        )}
        {settings?.enabled && settings.canShare && tour && !prepared && (
          <section>
            <p>{t("pub.targets")}</p>
            {hasFrames && (
              <>
                <Checkbox label={t("pub.includeFrames")} checked={includeFrameContents} disabled={busy}
                  onChange={e => setIncludeFrameContents(e.target.checked)} />
                <p>{t(includeFrameContents ? "pub.frameDetails" : "pub.frameTitles")}</p>
              </>
            )}
            <Select
              label={t("pub.days")}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              disabled={busy}
              options={[
                { value: "1", label: t("pub.day") },
                { value: "7", label: t("pub.week") },
                { value: "30", label: t("pub.month") },
              ]}
            />
            <Checkbox
              label={t("pub.copy")}
              checked={allowCopy}
              disabled={busy}
              onChange={(e) => setAllowCopy(e.target.checked)}
            />
            {allowCopy && <p>{t("pub.copyHint")}</p>}
            <Checkbox
              label={t("tf.allow")}
              checked={allowFeedback}
              disabled={busy}
              onChange={(e) => setAllowFeedback(e.target.checked)}
            />
            {allowFeedback && <p>{t("tf.allowHint")}</p>}
            {!canPublish && <p>{t("pub.notReady")}</p>}
            <Button icon="eye" variant="primary" disabled={busy || !canPublish} onClick={prepare}>
              {t("pub.prepare")}
            </Button>
          </section>
        )}
        {prepared && !secret && (
          <section>
            <p>{t("pub.frozen")}</p>
            {hasFrames && <p>{t(includeFrameContents ? "pub.frameDetails" : "pub.frameTitles")}</p>}
            {prepared.omitted && <p role="alert">{t("pub.omitted", { count: prepared.omitted })}</p>}
            <strong>{t("pub.inventory", { count: prepared.snapshot.widgets.length })}</strong>
            <ul>
              {prepared.snapshot.widgets.map((w) => (
                <li key={w.id}>
                  <span>{t(w.type === "frame" ? "pub.frame" : w.type === "text" ? "pub.text" :
                    w.type === "shape" ? "pub.shape" : w.type === "connector" ? "pub.connector" : "pub.note")}</span>
                  <div>{w.title}</div>
                  {w.frontVisual && <VisualSample visual={w.frontVisual} />}
                  <div>{w.content || (!w.title && t("pub.emptyText"))}</div>
                </li>
              ))}
            </ul>
            <strong>{prepared.snapshot.tour.title}</strong>
            {prepared.snapshot.tour.goal && <p>{prepared.snapshot.tour.goal}</p>}
            <ul>
              {prepared.snapshot.tour.order.map((id, i) => {
                const step = prepared.snapshot.tour.byId[id]!;
                return (
                  <li key={id}>
                    <span>{t("pub.step", { number: i + 1 })}</span>
                    <div>{step.title}</div>
                    <div>{step.caption}</div>
                    {[...(step.accents ?? []), ...(step.captions ?? [])]
                      .sort((a,b) => a.startMs - b.startMs)
                      .map(cue => {
                        const anchor = "anchor" in cue ? cue.anchor : null;
                        const item = anchor?.kind === "widget" ? prepared.snapshot.widgets.find(w => w.id === anchor.widgetId) : null;
                        return <div key={cue.id}>
                          <Button size="compact" icon="play" disabled={busy} onClick={() => {
                            setView({ startId: id, startOffsetMs: cue.startMs });
                            if (anchor?.kind === "region") setSeen(old => [...old, cue.id]);
                          }}>
                            {cue.startMs / 1000}–{cue.endMs / 1000} · {"text" in cue ? t("tm.captions") : t(`ta.fx.${cue.effect}`)}
                          </Button>
                          <div>{"text" in cue ? cue.text : item?.title || item?.content || (anchor?.kind === "region" ? t("pub.area") : "")}</div>
                          {anchor?.kind === "region" && !seen.includes(cue.id) && <p>{t("pub.previewRegion")}</p>}
                        </div>;
                      })}
                  </li>
                );
              })}
            </ul>
            <p>
              {date(prepared.expiresAt)} · {t(prepared.allowCopy ? "pub.copyAllowed" : "pub.view")}
            </p>
            <p>{t(prepared.allowFeedback ? "tf.enabled" : "tf.disabled")}</p>
            <Button icon="play" disabled={busy} onClick={() => setView({})}>
              {t("pub.preview")}
            </Button>
            <p className="pub-warning">{t("pub.warning")}</p>
            {active && <p>{t("pub.replaceHint")}</p>}
            <Checkbox
              label={t("pub.reviewed")}
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
          </section>
        )}
        {!prepared || secret ? (
          <>
            {!initialId && <strong>{t("pub.issued")}</strong>}
            {settings && !initialId && !listed.length && <p>{t("pub.noLinks")}</p>}
            {listed.map((item) => (
              <section key={item.publicationId}>
                <h3>{item.title}</h3>
                <p>
                  {date(item.expiresAt)} · {t(item.allowCopy ? "pub.copyAllowed" : "pub.view")}
                </p>
                <p>{t(item.allowFeedback ? "tf.enabled" : "tf.disabled")}</p>
                <Button variant="ghost-danger" disabled={busy} onClick={() => setConfirm(item)}>
                  {t("pub.revoke")}
                </Button>
              </section>
            ))}
            {!initialId && settings?.enabled && settings.canSetPolicy && (
              <section>
                <strong>{t("pub.org", { org })}</strong>
                <Button variant="ghost-danger" disabled={busy} onClick={() => setConfirm("disable")}>
                  {t("pub.disable")}
                </Button>
              </section>
            )}
          </>
        ) : null}
      </div>
      {message && (
        <div role="alert" className="ta-notice">
          {message}
          {!settings && (
            <Button onClick={() => void run(async () => setSettings(await call<Settings>(path)))}>
              {t("pub.retry")}
            </Button>
          )}
        </div>
      )}
      {prepared && !secret && (
        <footer className="ta-foot">
          <Button
            icon="link"
            variant="primary"
            loading={busy}
            disabled={!canPublish || !checked || needsPreview || busy}
            onClick={activate}
          >
            {t(active ? "pub.replace" : "pub.activate")}
          </Button>
        </footer>
      )}
      {view && prepared && <GuestPreview snapshot={prepared.snapshot} {...view} onClose={() => setView(undefined)} />}
      {confirm && (
        <ConfirmDialog
          onCancel={() => setConfirm(undefined)}
          onConfirm={confirmAction}
          title={
            typeof confirm === "string"
              ? t(confirm === "enable" ? "pub.policyTitle" : "pub.disableTitle", { org })
              : t("pub.revokeTitle", { title: confirm.title })
          }
          confirmLabel={t(
            confirm === "enable" ? "pub.enable" : confirm === "disable" ? "pub.disable" : "pub.revoke",
          )}
        >
          {t(
            confirm === "enable"
              ? "pub.policy"
              : confirm === "disable"
                ? "pub.disableBody"
                : "pub.revokeBody",
          )}
        </ConfirmDialog>
      )}
    </aside>
  );
}
