import { feedbackTextError } from "@remo/model";
import { Badge, Button, ConfirmDialog, IconButton, Input, Textarea } from "@remo/ui";
import { useEffect, useRef, useState } from "react";
import { PlainComment, PlainReply } from "../PlainComment";
import { formatMoment } from "../format";
import { useI18n } from "../i18n";
import { FeedbackContact } from "./FeedbackContact";
import { GuestCanvas, GuestPreview, type GuestSnapshot } from "./GuestCanvas";
import { useFeedback, type FeedbackThread, type Original } from "./useFeedback";

type Guest = { snapshot: GuestSnapshot; stepId: string; offsetMs?: number; secret: string; ask: boolean };
interface Props {
  path: string;
  guest?: Guest;
  limited?: boolean;
  onClose: () => void;
}

const actions = {
  report: ["tf.report", "tf.reportBody"],
  hide: ["tf.hide", "tf.hideBody"],
  delete: ["tf.delete", "tf.deleteBody"],
  purge: ["tf.purge", "tf.purgeBody"],
} as const;

function Identity({ thread }: { thread: FeedbackThread }) {
  const { t } = useI18n();
  return (
    <div className="tf-identity">
      <b dir="auto">{thread.name || t("tf.guest")}</b>
      {thread.name && <span>{t("tf.supplied")}</span>}
      {thread.verified && (
        <Badge tone="success" icon="check">
          {t("tf.verified")}
        </Badge>
      )}
    </div>
  );
}

function ThreadStatus({ thread }: { thread: FeedbackThread }) {
  const { t, lang } = useI18n();
  return (
    <>
      <div className="tf-tags">
        {thread.reported && <Badge tone="warning">{t("tf.reported")}</Badge>}
        {thread.status === "hidden" && <Badge>{t("tf.hidden")}</Badge>}
        {thread.closed ? (
          <Badge>{t("tf.closed")}</Badge>
        ) : (
          thread.status !== "hidden" && (
            <Badge tone={thread.status === "answered" ? "success" : "info"}>
              {t(thread.status === "answered" ? "tf.answered" : "tf.open")}
            </Badge>
          )
        )}
      </div>
      {thread.deleteAt && (
        <span className="ta-meta">
          {t("tf.until", {
            date: new Date(thread.deleteAt).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }),
          })}
        </span>
      )}
    </>
  );
}

function momentLabel(ms?: number | null) {
  return ms == null ? "" : Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
}

function Step({ thread }: { thread: FeedbackThread }) {
  const { t } = useI18n();
  return (
    <span className="ta-meta">
      {[thread.tourTitle, t("pub.step", { number: thread.stepNumber }), momentLabel(thread.offsetMs), thread.stepTitle]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

function useWritingError() {
  const { t } = useI18n();
  return (value: string) => {
    const issue = feedbackTextError(value);
    return issue ? t(issue === "FEEDBACK_LINK" ? "tf.link" : "tf.markup") : undefined;
  };
}

// The keyed view is replaced only for a deliberate navigation. Polls never steal focus.
function focusContent(node: HTMLDivElement | null) {
  node?.focus({ preventScroll: true });
}

export function FeedbackPanel({ path, guest, onClose, limited }: Props) {
  const { t, lang } = useI18n();
  const [asking, setAsking] = useState(Boolean(guest?.ask));
  const [selected, setSelected] = useState("");
  const [sent, setSent] = useState(false);
  const [offset, setOffset] = useState(0);
  const [question, setQuestion] = useState("");
  const [name, setName] = useState("");
  const [reply, setReply] = useState("");
  const [confirm, setConfirm] = useState<keyof typeof actions>();
  const [preview, setPreview] = useState<Original>();
  const [changed, setChanged] = useState(false);
  const root = useRef<HTMLElement>(null);
  const writingError = useWritingError();
  const api = useFeedback(path, guest?.secret, selected, offset, asking);
  const { page, busy, error, failure, run, refresh, clear } = api;
  const current = page?.threads.find((row) => row.threadId === selected);
  const expired = error === "tf.expired" || failure === "tf.expired";
  const title = t(asking ? "tf.ask" : guest ? "tf.mine" : "tf.inbox");

  function choose(id: string) {
    setSelected(id);
    setAsking(false);
    setChanged(false);
    setSent(false);
    setReply("");
    setPreview(undefined);
    setConfirm(undefined);
    clear();
  }
  function back() {
    if (busy) return;
    if (selected) choose("");
    else onClose();
  }

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || confirm || preview || !root.current?.getClientRects().length) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      back();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  });

  const ask = () => {
    if (!guest || !question.trim() || writingError(name) || writingError(question)) return;
    void run<{ threadId: string }>(
      {
        action: "ask",
        stepId: guest.stepId,
        offsetMs: guest.offsetMs,
        text: question.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      },
      (result) => {
        choose(result.threadId);
        setSent(true);
        setQuestion("");
        setName("");
        setOffset(0);
      },
    );
  };

  const guestGone = Boolean(current?.guestExpiresAt && Date.parse(current.guestExpiresAt) <= Date.now());
  const canReply = Boolean(
    current &&
      !limited &&
      !guestGone &&
      !current.closed &&
      current.status !== "hidden" &&
      current.messages.length < 100,
  );
  const send = () => {
    if (!canReply || !reply.trim() || writingError(reply)) return;
    void run({ action: "reply", threadId: selected, text: reply.trim() }, () => {
      setReply("");
      setSent(false);
    });
  };
  const moderate = () => {
    if (!confirm || !current) return;
    setConfirm(undefined);
    const body = confirm === "purge" ? { publicationId: current.publicationId } : { threadId: selected };
    void run({ action: confirm, ...body }, () => {
      if (confirm === "delete" || confirm === "purge") {
        setOffset(0);
        choose("");
      }
    });
  };
  const tour = guest?.snapshot.tour;
  const canSend = Boolean(
    !busy && !expired && question.trim() && !writingError(question) && !writingError(name),
  );
  const problem = error ?? failure;

  return (
    <aside
      ref={root}
      tabIndex={-1}
      className={guest ? "guest-card tf-panel" : "tour-editor tf-panel"}
      aria-label={title}
    >
      <header className="ta-strip ta-head">
        {(selected || !guest) && (
          <IconButton
            icon="chevron-left"
            size="compact"
            disabled={busy}
            label={t(selected ? "tf.back" : "pub.back")}
            onClick={back}
          />
        )}
        <h2>{title}</h2>
        {!asking && (
          <Button
            disabled={busy}
            size="compact"
            variant="ghost"
            onClick={() => {
              clear();
              void refresh();
            }}
          >
            {t("tf.refresh")}
          </Button>
        )}
      </header>

      <div
        tabIndex={-1}
        ref={focusContent}
        key={asking ? "compose" : selected || String(offset)}
        className="tf-content"
      >
        {asking && guest && tour ? (
          <>
            <div className="tf-scene">
              <GuestCanvas snapshot={guest.snapshot} focusId={guest.stepId} offsetMs={guest.offsetMs} />
              <div>
                <span className="ta-meta">
                  {t("pub.step", { number: tour.order.indexOf(guest.stepId) + 1 })}
                  {guest.offsetMs != null && " · " + momentLabel(guest.offsetMs)}
                </span>
                <h3>{tour.byId[guest.stepId]?.title || tour.title}</h3>
              </div>
            </div>
            <p>{t("tf.private")}</p>
            <Textarea
              label={t("tf.question")}
              rows={4}
              value={question}
              maxLength={4000}
              disabled={busy}
              error={writingError(question)}
              onChange={(event) => {
                clear();
                setQuestion(event.target.value);
              }}
            />
            <Input
              label={t("tf.name")}
              value={name}
              maxLength={80}
              disabled={busy}
              error={writingError(name)}
              onChange={(event) => {
                clear();
                setName(event.target.value);
              }}
            />
            <p className="tf-hint">{t("tf.stored")}</p>
            <Button variant="primary" disabled={!canSend} onClick={ask}>
              {t("tf.send")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => choose("")}>
              {t("tf.mine")}
            </Button>
          </>
        ) : (
          <>
            {!page && !problem && <p role="status">{t("pub.loading")}</p>}
            {sent && current?.messages.length === 1 && (
              <Badge tone="success" icon="check">
                {t("tf.sent")}
              </Badge>
            )}
            {page && !selected && (
              <>
                {!page.threads.length && <p>{t(guest ? "tf.empty" : "tf.none")}</p>}
                {page.threads.map((thread) => (
                  <article className="tf-row" key={thread.threadId}>
                    <Step thread={thread} />
                    {!guest && <Identity thread={thread} />}
                    <Button
                      className="tf-summary"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => choose(thread.threadId)}
                    >
                      {thread.messages[0]?.text || t("tf.question")}
                    </Button>
                    <div className="tf-shortcuts">
                      <ThreadStatus thread={thread} />
                      {thread.messages.length > 0 && (
                        <span className="ta-meta">
                          {formatMoment(thread.messages[thread.messages.length - 1]!.createdAt, lang)}
                        </span>
                      )}
                    </div>
                  </article>
                ))}
                <div className="tf-shortcuts">
                  {offset > 0 && (
                    <Button
                      disabled={busy}
                      size="compact"
                      onClick={() => setOffset(Math.max(0, offset - 20))}
                    >
                      {t("tf.previous")}
                    </Button>
                  )}
                  {page.more && (
                    <Button
                      disabled={busy}
                      size="compact"
                      onClick={() => setOffset(offset + page.threads.length)}
                    >
                      {t("tf.next")}
                    </Button>
                  )}
                </div>
              </>
            )}
            {page && selected && !current && <p>{t("tf.unavailable")}</p>}
            {current && (
              <article className="tf-thread">
                <Step thread={current} />
                {!guest && <Identity thread={current} />}
                <ThreadStatus thread={current} />
                {guest ? (
                  <Button
                    icon="eye"
                    disabled={busy}
                    onClick={() => setPreview({ snapshot: guest.snapshot, changed: false })}
                  >
                    {t("tf.frame")}
                  </Button>
                ) : (
                  <>
                    {changed && <p role="status">{t("tf.changed")}</p>}
                    <Button
                      icon="eye"
                      disabled={busy}
                      onClick={() => {
                        void run<Original>({ action: "frame", threadId: selected }, (result) => {
                          setChanged(result.changed);
                          setPreview(result);
                        });
                      }}
                    >
                      {t("tf.frame")}
                    </Button>
                  </>
                )}
                <div className="tf-messages" aria-live="polite">
                  {current.messages.map((message, i) => {
                    const author =
                      message.author === "team" ? t("tf.team") : guest ? t("tf.you") : t("tf.guest");
                    return (
                      <div
                        key={message.createdAt + i}
                        className={message.author === "team" ? "tf-team" : "tf-guest"}
                      >
                        <PlainComment
                          author={author}
                          avatar={author}
                          text={message.text}
                          createdAt={message.createdAt}
                        />
                      </div>
                    );
                  })}
                </div>
                {limited && <p>{t("tf.limited")}</p>}
                {guestGone && !current.closed && <p>{t("tf.guestGone")}</p>}
                {canReply && (
                  <>
                    <PlainReply
                      label={t("tf.reply")}
                      rows={2}
                      value={reply}
                      disabled={busy}
                      error={writingError(reply)}
                      hint={guest ? undefined : t("tf.direct")}
                      onChange={(event) => {
                        clear();
                        setReply(event.target.value);
                      }}
                      onSend={send}
                    />
                    <Button
                      variant="primary"
                      disabled={busy || !reply.trim() || !!writingError(reply)}
                      onClick={send}
                    >
                      {t(guest ? "tf.respond" : "tf.sendReply")}
                    </Button>
                  </>
                )}
                {current.messages.length >= 100 && <p>{t("tf.full")}</p>}
                {guest &&
                  !current.closed &&
                  (current.verified ? (
                    <Badge tone="success" icon="check">
                      {t("tf.verified")}
                    </Badge>
                  ) : (
                    <FeedbackContact threadId={selected} api={api} />
                  ))}
                <div className="tf-shortcuts tf-moderation">
                  {guest ? (
                    !current.reported && (
                      <Button
                        variant="ghost-danger"
                        size="compact"
                        disabled={busy}
                        onClick={() => setConfirm("report")}
                      >
                        {t("tf.report")}
                      </Button>
                    )
                  ) : (
                    <>
                      {!limited && !current.closed && current.status !== "hidden" && (
                        <Button
                          variant="ghost"
                          size="compact"
                          disabled={busy}
                          onClick={() => setConfirm("hide")}
                        >
                          {t("tf.hide")}
                        </Button>
                      )}
                      <Button
                        variant="ghost-danger"
                        size="compact"
                        disabled={busy}
                        onClick={() => setConfirm("delete")}
                      >
                        {t("tf.delete")}
                      </Button>
                      {current.closed && (
                        <Button variant="ghost-danger" disabled={busy} onClick={() => setConfirm("purge")}>
                          {t("tf.purge")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </article>
            )}
          </>
        )}
      </div>
      {problem && (
        <div className="tf-error" role="alert">
          {t(problem)}
          {expired && guest && <Button onClick={() => location.reload()}>{t("tf.reload")}</Button>}
        </div>
      )}
      {guest && (
        <footer className="ta-foot">
          <Button disabled={busy} onClick={onClose}>
            {t("tg.back")}
          </Button>
        </footer>
      )}
      {preview && current && (
        <GuestPreview
          snapshot={preview.snapshot}
          startId={current.stepId}
          startOffsetMs={current.offsetMs ?? undefined}
          onClose={() => setPreview(undefined)}
        />
      )}
      {confirm && current && (
        <ConfirmDialog
          title={t(actions[confirm][0])}
          confirmLabel={t(actions[confirm][0])}
          onCancel={() => setConfirm(undefined)}
          onConfirm={moderate}
        >
          {t(actions[confirm][1])}
        </ConfirmDialog>
      )}
    </aside>
  );
}
