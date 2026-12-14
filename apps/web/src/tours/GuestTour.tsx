import { FeedbackPanel } from "./FeedbackPanel";
import { brandName } from "@remo/brand";
import { BrandMark, Button } from "@remo/ui";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { call } from "../apiCall";
import { useI18n } from "../i18n";
import { GuestCanvas, type GuestSnapshot } from "./GuestCanvas";
import { GuestCopy } from "./GuestCopy";

interface Release {
  publicationId: string;
  snapshot: GuestSnapshot;
  expiresAt: string;
  allowCopy: boolean;
  allowFeedback: boolean;
}

function readLink() {
  const hash = new URLSearchParams(location.hash.slice(1));
  return { secret: hash.get("key") ?? "", start: hash.get("step") ?? "" };
}

export function GuestTour({ publicationId }: { publicationId: string }) {
  const { t } = useI18n();
  const [link, setLink] = useState(readLink);
  const [release, setRelease] = useState<Release | null | undefined>();
  const path = "/publications/" + encodeURIComponent(publicationId);
  useLayoutEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.append(meta);
    const read = () => setLink(readLink());
    window.addEventListener("hashchange", read);
    return () => {
      meta.remove();
      window.removeEventListener("hashchange", read);
    };
  }, []);

  useLayoutEffect(() => {
    setRelease(undefined);
    let stopped = false;
    let busy = false;
    let watchdog = 0;
    let timer = 0;
    let validUntil = 0;
    let expiry = 0;
    const stop = () => {
      stopped = true;
      clearTimeout(watchdog);
      clearInterval(timer);
    };
    const deny = () => {
      stop();
      setRelease(null);
    };
    const check = async () => {
      if (stopped) return;
      const now = Date.now();
      if (
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(publicationId) ||
        !link.secret ||
        (validUntil && now >= validUntil)
      )
        return deny();
      if (busy) return;
      busy = true;
      const request = { method: "POST", body: { key: link.secret } };
      try {
        if (validUntil) {
          const response = await call<{ active: boolean }>(path + "/check", request);
          if (stopped) return;
          if (response.active !== true || Date.now() >= validUntil) return deny();
        } else {
          const data = await call<Release>(path + "/open", request);
          if (stopped) return;
          expiry = Date.parse(data.expiresAt);
          if (
            data.publicationId !== publicationId ||
            !Number.isFinite(expiry) ||
            ![1, 2].includes(data.snapshot.schema) ||
            (data.snapshot.tour.schema !== 1 && data.snapshot.tour.schema !== data.snapshot.schema) ||
            !data.snapshot.tour.order.length
          )
            return deny();
          setRelease(data);
        }
        // Measure from request start. A slow response cannot extend the last lease.
        validUntil = Math.min(expiry, now + 20_000);
        if (Date.now() >= validUntil) return deny();
        clearTimeout(watchdog);
        watchdog = window.setTimeout(deny, validUntil - Date.now());
        busy = false;
      } catch {
        if (!stopped) deny();
      }
    };
    const pageHide = () => flushSync(deny);
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setLink(readLink());
    };
    timer = window.setInterval(check, 5_000);
    watchdog = window.setTimeout(deny, 20_000);
    window.addEventListener("offline", deny);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    document.addEventListener("visibilitychange", check);
    void check();
    return () => {
      stop();
      window.removeEventListener("offline", deny);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
      document.removeEventListener("visibilitychange", check);
    };
  }, [link, path, publicationId]);

  return (
    <main className="guest-tour">
      {release ? (
        <Experience release={release} path={path} {...link} onDeny={() => setRelease(null)} />
      ) : release === undefined ? (
        <p role="status">{t("tg.loading")}</p>
      ) : (
        <section className="guest-card guest-unavailable">
          <h1>{t("tg.unavailable")}</h1>
          <p>{t("tg.expired")}</p>
          <Button onClick={() => setLink(readLink())}>{t("tg.retry")}</Button>
        </section>
      )}
    </main>
  );
}

function Experience({
  release,
  path,
  secret,
  start,
  onDeny,
}: {
  release: Release;
  path: string;
  secret: string;
  start: string;
  onDeny: () => void;
}) {
  const { t, lang, productName } = useI18n();
  const { snapshot, allowCopy } = release;
  const { tour } = snapshot;
  const valid = tour.order.includes(start);
  const [playing, setPlaying] = useState(valid);
  const [feedback, setFeedback] = useState<"ask" | "list">();
  const [ended, setEnded] = useState(false);
  const [offsetMs, setOffset] = useState<number>();
  const [copying, setCopying] = useState(false);
  const [stepId, setStepId] = useState(valid ? start : tour.order[0]!);
  const requests = useRef(new Map<string, string>());
  const remember = useCallback(
    (step: string) => {
      setStepId(step);
      history.replaceState(history.state, "", "#" + new URLSearchParams({ key: secret, step }));
    },
    [secret],
  );
  if (feedback && release.allowFeedback) {
    return (
      <FeedbackPanel
        path={path}
        guest={{ secret, snapshot, stepId, offsetMs, ask: feedback === "ask" }}
        onClose={() => setFeedback(undefined)}
      />
    );
  }
  if (copying)
    return (
      <GuestCopy
        path={path}
        secret={secret}
        stepId={stepId}
        offsetMs={tour.schema === 2 ? offsetMs : undefined}
        requests={requests.current}
        onBack={() => setCopying(false)}
        onDeny={onDeny}
      />
    );

  const copy = (before?: () => void) =>
    allowCopy && (
      <Button
        icon="copy"
        onClick={() => {
          before?.();
          setCopying(true);
        }}
      >
        {t("tg.copy")}
      </Button>
    );
  if (playing)
    return (
      <GuestCanvas
        key="player"
        snapshot={snapshot}
        play={{
          startId: stepId,
          startOffsetMs: offsetMs,
          startEnded: ended,
          onStep: remember,
          onClose: () => {
            setPlaying(false);
            setOffset(undefined);
            setEnded(false);
          },
          action: (capture) => {
            const rememberTime = () => {
              const moment = capture();
              remember(moment.stepId);
              setOffset(moment.offsetMs);
              setEnded(moment.ended);
            };
            return (
              (allowCopy || release.allowFeedback) && (
                <div className="guest-action">
                  {release.allowFeedback && (
                    <Button
                      icon="comment"
                      onClick={() => {
                        rememberTime();
                        setFeedback("ask");
                      }}
                    >
                      {t("tf.ask")}
                    </Button>
                  )}
                  {copy(rememberTime)}
                </div>
              )
            );
          },
        }}
      />
    );

  const seconds = Math.ceil(
    tour.order.reduce(
      (sum, id) => sum + (tour.schema === 2 ? tour.byId[id]!.durationMs : tour.byId[id]!.seconds * 1000),
      0,
    ) / 1000,
  );
  const duration = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const resume = stepId !== tour.order[0];
  return (
    <section className="guest-card guest-cover">
      <BrandMark size={34} wordmark={brandName({ locale: lang, productName })} />
      <GuestCanvas snapshot={snapshot} />
      <span>{t("tg.summary", { total: tour.order.length, duration })}</span>
      <h1>{tour.title}</h1>
      {tour.goal && <p>{tour.goal}</p>}
      {start && !valid && <p role="status">{t("tg.noStep")}</p>}
      <div className="guest-buttons">
        <Button variant="primary" icon="play" onClick={() => setPlaying(true)}>
          {resume ? t("tg.resume", { number: tour.order.indexOf(stepId) + 1 }) : t("tg.start")}
        </Button>
        {copy()}
      </div>
      {release.allowFeedback && (
        <Button variant="ghost" icon="comment" onClick={() => setFeedback("list")}>
          {t("tf.mine")}
        </Button>
      )}
    </section>
  );
}
