import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import { Button, Checkbox, ConfirmDialog, IconButton, Input, Select, Textarea } from "@remo/ui";
import { ApiError, call } from "../apiCall";
import { writeClipboard } from "../clipboard";
import { useI18n, type TranslationKey } from "../i18n";
import { clientConfig } from "../mcpConfig";
import type { Tour, TourStep } from "../tourTypes";
import { tourDuration } from "./authorDraft";
import { useTargetLabels } from "./TourTargets";

interface Source {
  boardId: string;
  title: string;
}
interface Task {
  taskId: string;
  tourId: string;
  expiresAt: string;
  token: string;
  sources: { boardId: string; token: string }[];
}
interface Proposal {
  digest: string;
  draft: Tour;
  imported: boolean;
  sourceRefs: { stepId: string; boardId: string; widgetId: string }[];
}
interface Props {
  boardId: string;
  tours: Tour[];
  board: BoardDocument;
  onClose: (saved?: Tour) => void;
}

function Copy({ label, value }: { label: TranslationKey; value: string }) {
  const { t } = useI18n();
  const [result, setResult] = useState<boolean>();
  return (
    <>
      <Button size="compact" icon="copy" onClick={async () => setResult(await writeClipboard(value))}>
        {t(label)}
      </Button>
      {result !== undefined && <p role="status">{t(result ? "td.copied" : "td.copyFailed")}</p>}
    </>
  );
}

function Handoff({
  task,
  base,
  onImport,
  busy,
}: {
  task: Task;
  base: Tour;
  onImport: (json: string) => void;
  busy: boolean;
}) {
  const { t, stage } = useI18n();
  const [raw, setRaw] = useState("");
  const ids = JSON.stringify({ taskId: task.taskId, tourId: task.tourId });
  const servers = task.sources.map(({ boardId }, i) => ["remuka_source_" + (i + 1), boardId]);
  const prompt = t("td.prompt", { ids, servers: JSON.stringify(servers), revision: base.revision ?? "" });
  return (
    <>
      <section className="ta-route">
        <h3>{t("td.setup")}</h3>
        <p>{t("td.setupHelp")}</p>
        {stage && <p>{t("td.stage")}</p>}
        <Copy
          label="td.config"
          value={clientConfig(
            task.token,
            task.sources.map((item) => item.token),
          )}
        />
      </section>
      <section className="ta-route">
        <h3>{t("td.instructions")}</h3>
        <details>
          <summary>{t("td.preview")}</summary>
          <p>{prompt}</p>
        </details>
        <Copy label="td.copy" value={prompt} />
      </section>
      <section className="ta-route">
        <h3>{t("td.wait")}</h3>
        <p>{t("td.poll")}</p>
        <details>
          <summary>{t("td.json")}</summary>
          <div className="ta-route">
            <p>{t("td.unverified")}</p>
            <Copy
              label="td.template"
              value={JSON.stringify({ ...base, tourId: task.tourId, revision: null }, null, 2)}
            />
            <Textarea rows={5} label={t("td.paste")} value={raw} onChange={(e) => setRaw(e.target.value)} />
            <Button disabled={busy || !raw.trim()} onClick={() => onImport(raw)}>
              {t("td.import")}
            </Button>
          </div>
        </details>
      </section>
    </>
  );
}

function Comparison({
  base,
  proposal,
  board,
  sources,
}: {
  base: Tour;
  proposal: Proposal;
  board: BoardDocument;
  sources: Source[];
}) {
  const { t } = useI18n();
  const { targetName, widgetName } = useTargetLabels(board);
  const { draft } = proposal;
  function scene(step: TourStep) {
    const pointer = step.point && board.readWidget(step.point);
    return (
      <>
        <strong>{step.title}</strong>
        <p>{step.caption}</p>
        <p>{t("td.scene", { target: targetName(step.target), seconds: step.seconds })}</p>
        {step.point && (
          <p>{t("td.pointer", { target: pointer ? widgetName(pointer) : t("ta.missingPoint") })}</p>
        )}
      </>
    );
  }
  return (
    <>
      <div className="ta-route">
        {proposal.imported && <p>{t("td.unverified")}</p>}
        <p>
          {t("td.original")} · {base.title} · {tourDuration(base)}
        </p>
        <p>{base.goal}</p>
        <h3>
          {t("td.proposal")} · {draft.title} · {tourDuration(draft)}
        </h3>
        <p>{draft.goal}</p>
      </div>
      {Array.from({ length: Math.max(base.order.length, draft.order.length) }, (_, i) => {
        const old = base.byId[base.order[i] ?? ""];
        const next = draft.byId[draft.order[i] ?? ""];
        const same =
          old &&
          next &&
          JSON.stringify({ ...old, stepId: null }) === JSON.stringify({ ...next, stepId: null });
        return (
          <section key={i} className="ta-route">
            <h3>{t("td.step", { n: i + 1 })}</h3>
            {old && !same && (
              <div className="td-before">
                <p>{t("td.original")}</p>
                {scene(old)}
              </div>
            )}
            {next ? (
              <div className="td-after">
                <p>{t(same ? "td.same" : "td.proposal")}</p>
                {scene(next)}
                {proposal.sourceRefs
                  .filter((ref) => ref.stepId === next.stepId)
                  .map((ref, index) => {
                    const name = sources.find((s) => s.boardId === ref.boardId)?.title ?? t("td.current");
                    return (
                      <p key={index}>
                        {t("td.source", { name })} · {ref.widgetId}
                      </p>
                    );
                  })}
              </div>
            ) : (
              <p>{t("td.removed")}</p>
            )}
          </section>
        );
      })}
      <p>{t("td.check")}</p>
    </>
  );
}

function errorKey(error: unknown): TranslationKey {
  if (!(error instanceof ApiError)) return error instanceof SyntaxError ? "td.invalid" : "ta.failed";
  if (error.status === 402) return "td.upgrade";
  if (error.status === 403) return "td.denied";
  if (error.status === 404 || error.status === 401 || error.status === 410) return "td.revoked";
  if (error.status === 409) return "td.conflict";
  if (error.status === 422 || error.status === 413)
    return error.code === "TOUR_LIMIT" ? "ta.limit" : "td.invalid";
  return "ta.failed";
}

export function DraftTask({ boardId, tours, board, onClose }: Props) {
  const { t, lang } = useI18n();
  const path = "/boards/" + encodeURIComponent(boardId) + "/tour-tasks";
  const [options, setOptions] = useState<Source[]>();
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [baseId, setBaseId] = useState(tours[0]?.tourId);
  const base = tours.find((item) => item.tourId === baseId);
  const [audience, setAudience] = useState("");
  const [goal, setGoal] = useState(base?.goal ?? "");
  const [seconds, setSeconds] = useState("90");
  const [allowed, setAllowed] = useState(false);
  const [active, setActive] = useState<{ task: Task; base: Tour }>();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [approved, setApproved] = useState<string>();
  const [problem, setProblem] = useState<TranslationKey>();
  const [blocked, setBlocked] = useState<TranslationKey>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const attempt = useRef<{ key: string; requestId: string }>();
  const generation = useRef(0);
  const taskId = active?.task.taskId;
  const valid =
    audience.trim() && goal.trim() && Number.isInteger(+seconds) && +seconds >= 1 && +seconds <= 12000;
  const post = <T,>(body: object) => call<T>(path, { method: "POST", body });

  useEffect(() => {
    let live = true;
    call<{ sources: Source[] }>(path, { method: "POST", body: { action: "options" } }).then(
      (result) => {
        if (live) setOptions(result.sources);
      },
      (error) => {
        if (live) setProblem(errorKey(error));
      },
    );
    return () => {
      live = false;
    };
  }, [path]);

  useEffect(() => {
    if (taskId || proposal?.digest || blocked) scroll.current?.scrollTo(0, 0);
    scroll.current?.focus();
  }, [taskId, proposal?.digest, blocked]);

  const fail = useCallback(
    (error: unknown) => {
      const message = errorKey(error);
      if (taskId && ["td.conflict", "td.revoked", "td.denied", "td.upgrade"].includes(message)) {
        setBlocked(message);
        setProposal(null);
        setOptions([]);
        setApproved(undefined);
        setProblem(undefined);
      } else setProblem(message);
    },
    [taskId],
  );

  // Any successful mutation supersedes an in-flight read. Never display stale text
  // after a failed access check, or transfer approval to a revised proposal.
  useEffect(() => {
    if (!taskId || busy || blocked) return;
    let live = true;
    async function check() {
      const ticket = ++generation.current;
      try {
        const result = await call<{ proposal: Proposal | null }>(path, {
          method: "POST",
          body: { action: "review", taskId },
        });
        if (!live || ticket !== generation.current) return;
        setProposal(result.proposal);
        setProblem((value) => (value === "ta.failed" ? undefined : value));
      } catch (error) {
        if (!live || ticket !== generation.current) return;
        setProposal(null);
        setApproved(undefined);
        fail(error);
      }
    }
    const timer = window.setInterval(check, 5000);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [path, taskId, busy, blocked, fail]);

  const back = () => {
    if (busy) return;
    if (!taskId) onClose();
    else if (blocked === "td.revoked") void run("cancel");
    else setConfirm(true);
  };
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || confirm || !scroll.current?.getClientRects().length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      back();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  });

  async function run(action: "start" | "import" | "review" | "accept" | "cancel", raw?: string) {
    if (busy) return;
    generation.current++;
    setConfirm(false);
    setProblem(undefined);
    setBusy(true);
    try {
      if (action === "start" && base) {
        const task = await post<Task>({
          action,
          baseTourId: base.tourId,
          baseRevision: base.revision,
          audience: audience.trim(),
          goal: goal.trim(),
          seconds: +seconds,
          sourceIds,
        });
        setActive({ task, base });
      } else if (action === "cancel") {
        await post({ action, taskId });
        onClose();
      } else if (action === "review") {
        const result = await post<{ proposal: Proposal | null }>({ action, taskId });
        setProposal(result.proposal);
      } else if (action === "import" || action === "accept") {
        const data = action === "import" ? { draft: JSON.parse(raw ?? "") } : { digest: proposal?.digest };
        const key = JSON.stringify([taskId, action, data]);
        if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
        const result = await post<{ proposal: Proposal; tour?: Tour }>({
          action,
          taskId,
          ...data,
          requestId: attempt.current.requestId,
        });
        if (action === "accept") onClose(result.tour);
        else setProposal(result.proposal);
      }
    } catch (error) {
      if (action === "cancel" && error instanceof ApiError && [404, 410].includes(error.status)) {
        onClose();
        return;
      }
      if (action === "review") setProposal(null);
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="tour-editor td-panel" aria-label={t("td.title")}>
      <header className="ta-strip ta-head">
        <IconButton icon="chevron-left" variant="ghost" label={t("ta.back")} onClick={back} disabled={busy} />
        <h2>{t("td.title")}</h2>
      </header>
      <div className="ta-scroll" tabIndex={-1} ref={scroll}>
        {blocked ? (
          <p role="alert">{t(blocked)}</p>
        ) : !active ? (
          <fieldset className="ta-draft" disabled={busy || !options}>
            <p>{t("td.intro")}</p>
            <Select
              label={t("td.base")}
              value={baseId ?? ""}
              options={tours.map((tour) => ({ label: tour.title, value: tour.tourId }))}
              onChange={(e) => {
                setBaseId(e.target.value);
                setGoal(tours.find((tour) => tour.tourId === e.target.value)?.goal ?? "");
                setAllowed(false);
              }}
            />
            <Input
              label={t("td.audience")}
              maxLength={180}
              placeholder={t("td.audienceHint")}
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
            />
            <Textarea
              rows={2}
              label={t("td.goal")}
              maxLength={180}
              placeholder={t("td.goalHint")}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
            <Input
              type="number"
              min={1}
              max={12000}
              label={t("td.seconds")}
              value={seconds}
              onChange={(e) => setSeconds(e.target.value)}
            />
            {!!options?.length && (
              <section className="ta-route">
                <h3>{t("td.sources")}</h3>
                <p>{t("td.sourceHelp")}</p>
                {options.map((source) => (
                  <Checkbox
                    key={source.boardId}
                    label={source.title}
                    checked={sourceIds.includes(source.boardId)}
                    disabled={sourceIds.length >= 5 && !sourceIds.includes(source.boardId)}
                    onChange={(e) => {
                      setSourceIds(
                        e.target.checked
                          ? [...sourceIds, source.boardId]
                          : sourceIds.filter((id) => id !== source.boardId),
                      );
                      setAllowed(false);
                    }}
                  />
                ))}
              </section>
            )}
            <p>{t("td.scope")}</p>
            <p>{t("td.warning")}</p>
            <Checkbox
              label={t("td.confirm")}
              checked={allowed}
              onChange={(e) => setAllowed(e.target.checked)}
            />
          </fieldset>
        ) : (
          <>
            <h3>{active.base.title}</h3>
            <p>
              {t("td.expiry", {
                time: new Date(active.task.expiresAt).toLocaleTimeString(lang, {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })}
            </p>
            {proposal ? (
              <>
                <Comparison base={active.base} proposal={proposal} board={board} sources={options ?? []} />
                <Checkbox
                  label={t("td.checked")}
                  checked={approved === proposal.digest}
                  onChange={(e) => setApproved(e.target.checked ? proposal.digest : undefined)}
                />
              </>
            ) : (
              <Handoff
                base={active.base}
                task={active.task}
                busy={busy}
                onImport={(raw) => void run("import", raw)}
              />
            )}
          </>
        )}
      </div>
      {problem && (
        <div className="ta-notice" role="alert">
          {t(problem)}
        </div>
      )}
      <footer className="ta-foot">
        {!active ? (
          <Button
            variant="primary"
            disabled={busy || !options || !allowed || !base || !valid}
            onClick={() => void run("start")}
          >
            {t("td.start")}
          </Button>
        ) : (
          <>
            <Button disabled={busy} variant="ghost" onClick={back}>
              {t(blocked === "td.revoked" ? "ta.back" : "td.cancel")}
            </Button>
            {!blocked &&
              (proposal ? (
                <Button
                  variant="primary"
                  disabled={busy || approved !== proposal.digest}
                  onClick={() => void run("accept")}
                >
                  {t("td.accept")}
                </Button>
              ) : (
                <Button disabled={busy} onClick={() => void run("review")}>
                  {t("td.refresh")}
                </Button>
              ))}
          </>
        )}
      </footer>
      {confirm && (
        <ConfirmDialog
          title={t("td.cancelTitle")}
          confirmLabel={t("td.cancel")}
          onCancel={() => setConfirm(false)}
          onConfirm={() => void run("cancel")}
        >
          {t("td.cancelBody")}
        </ConfirmDialog>
      )}
    </aside>
  );
}
