import { DraftTask } from "./DraftTask";
import { FeedbackPanel } from "./FeedbackPanel";
import { TourAccess } from "./TourAccess";
import { Publisher } from "./Publisher";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button, Checkbox, ConfirmDialog, Icon, IconButton, Input, Select, Textarea, type IconName } from "@remo/ui";
import { useI18n, type TranslationKey } from "../i18n";
import type { Tour, TourStep, TourTarget } from "../tourTypes";
import { targetExists } from "./geometry";
import { copyTour, dropStep, duplicateStep, freshTour, moveStep, newStep, replaceStep, tourDuration } from "./authorDraft";
import { TourTargets, useTargetLabels } from "./TourTargets";

export interface TourEditorProps {
  board: BoardDocument;
  widgets: Widget[];
  selectedIds: readonly string[];
  tours: Tour[];
  canEdit: boolean;
  selection: TourTarget | null;
  viewportTarget: TourTarget;
  deckTargets: TourTarget[];
  onSave: (tour: Tour) => Promise<Tour>;
  onDelete: (tour: Tour) => Promise<void>;
  onReload: () => Promise<void>;
  onPlay: (tour: Tour, startId?: string) => void;
  onClose: () => void;
  onLink: (tour: Tour, stepId: string) => Promise<void>;
}

function IconAction({ icon, label, disabled, onClick }: {
  icon: IconName; label: string; disabled?: boolean; onClick: () => void;
}) {
  return <IconButton icon={icon} label={label} title={label} disabled={disabled} onClick={onClick}
    variant={icon === "trash" ? "ghost-danger" : "ghost"} size="compact" />;
}

const validTime = (n: number) => Number.isInteger(n) && n >= 1 && n <= 120;

export function TourEditor(props: TourEditorProps) {
  const { board, tours, canEdit, selectedIds, deckTargets, onPlay, onClose, onLink } = props;
  const { lang, t } = useI18n();
  const { targetName, widgetName } = useTargetLabels(board);
  const root = useRef<HTMLElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const targets = useRef<HTMLDivElement>(null);
  const access = useContext(TourAccess);
  const [agent, setAgent] = useState(false);
  const [questions, setQuestions] = useState(false);
  const [publishId, setPublishId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Tour | null>(null);
  const [dirty, setDirty] = useState(false);
  const [stepId, setStepId] = useState("");
  const [replace, setReplace] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<TranslationKey | null>(null);
  const [confirm, setConfirm] = useState<Tour | "close" | "back" | null>(null);
  const step = draft?.byId[stepId];
  const index = draft?.order.indexOf(stepId) ?? -1;
  const conflict = message === "ta.conflict";
  const atLimit = tours.length >= 20;
  const issue = (item: TourStep) => !targetExists(board, item.target) ? "ta.repair"
    : item.point && !board.readWidget(item.point) ? "ta.repairPoint" : !validTime(item.seconds) ? "ta.invalidTime" : null;
  const invalidId = draft?.order.find(id => issue(draft.byId[id]!));
  const invalid = invalidId && draft ? issue(draft.byId[invalidId]!) : null;

  function open(tour: Tour | null) {
    setDraft(tour);
    setStepId(tour?.order[0] ?? "");
    setDirty(Boolean(tour && !tour.revision && tour.order.length));
    setMessage(null);
    setReplace(false);
    setCollapsed(false);
    setConfirm(null);
  }

  // Focus the new pane before paint. A later animation frame can steal
  // focus from someone who has already moved from the title to the goal.
  const editingId = draft?.tourId;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    el.querySelector(".ta-scroll")?.scrollTo(0, 0);
    (el.querySelector<HTMLElement>(editingId ? "input" : "button") ?? el).focus();
  }, [editingId]);

  function exit(action: "close" | "back") {
    if (pending) return;
    if (dirty) setConfirm(action);
    else if (action === "close") onClose();
    else open(null);
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !root.current?.getClientRects().length || confirm) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (collapsed) setCollapsed(false);
      else if (replace) setReplace(false);
      else exit(draft ? "back" : "close");
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  });

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function change(tour: Tour) {
    setDirty(true);
    setDraft(tour);
    if (!conflict) setMessage(null);
  }

  function choose(id: string) {
    setStepId(id);
    setReplace(false);
    if (!conflict) setMessage(null);
    requestAnimationFrame(() => {
      root.current?.querySelector(".ta-step[aria-current]")?.scrollIntoView({ block: "nearest" });
      form.current?.scrollIntoView({ block: "nearest" });
    });
  }

  function add(target: TourTarget) {
    if (!draft) return;
    if (replace && step) {
      const next = replaceStep(draft, stepId, target);
      change(next);
      choose(next.order[index]!);
    } else {
      const item = newStep(target);
      change({ ...draft, order: [...draft.order, item.stepId], byId: { ...draft.byId, [item.stepId]: item } });
      choose(item.stepId);
    }
  }

  function edit(patch: Partial<TourStep>) {
    if (!draft || !step) return;
    change({ ...draft, byId: { ...draft.byId, [stepId]: { ...step, ...patch } } });
  }

  async function submit(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setMessage(null);
    setConfirm(null);
    try {
      await action();
      open(null);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setMessage(code === "409" ? "ta.conflict" : code === "403" ? "ta.denied" :
        code === "422" ? "ta.invalid" : "ta.failed");
    } finally {
      setPending(false);
    }
  }

  function save(tour: Tour) {
    if (!tour.title.trim()) {
      setMessage("ta.titleRequired");
      root.current?.querySelector("input")?.focus();
      return;
    }
    void submit(() => props.onSave({ ...tour, title: tour.title.trim() }));
  }

  const summary = (tour: Tour) => t(tour.order.length === 1 ? "ta.oneStep" : "ta.summary",
    { count: tour.order.length, time: tourDuration(tour) });
  const defaultPoint = step?.target.kind === "widget" ? step.target.widgetId :
    step?.target.kind === "cell" ? step.target.frameId : undefined;
  const candidates = Array.from(new Set([defaultPoint, ...selectedIds, step?.point]))
    .flatMap(id => {
      const widget = id && board.readWidget(id);
      return widget ? [{ value: widget.id, label: widgetName(widget) }] : [];
    });

  if (agent && access?.publisher.manage && canEdit) {
    return <DraftTask key={access.boardId} boardId={access.boardId} tours={tours} board={board}
      onClose={(saved) => {
        setAgent(false);
        if (saved) open(saved);
        void props.onReload().catch(() => setMessage("ta.failed"));
      }} />;
  }
  if (questions && access?.publisher.manage) {
    return <FeedbackPanel limited={access.publisher.limited} path={"/boards/" + encodeURIComponent(access.boardId)}
      onClose={() => setQuestions(false)} />;
  }
  if (publishId !== null && access?.publisher.manage) {
    const route = tours.find(t => t.tourId === publishId);
    const hasFrames = route?.order.some(id => {
      const target = route.byId[id]!.target;
      return target.kind === "widget" && board.readWidget(target.widgetId)?.type === "frame";
    });
    return <Publisher hasFrames={Boolean(hasFrames)} boardId={access.boardId} canPublish={access.publisher.publish}
      tours={tours} initialId={publishId} onClose={() => setPublishId(null)} />;
  }

  return (
    <aside className={"tour-editor" + (collapsed ? " is-collapsed" : "")}
      aria-label={t("ta.tours")} ref={root} tabIndex={-1}>
      <header className="ta-strip ta-head">
        {draft && !collapsed && <IconAction icon="chevron-left" label={t("ta.back")} onClick={() => exit("back")} />}
        <h2 className="ta-ellipsis">{collapsed ? draft?.title || t("ta.untitled") : t("ta.tours")}</h2>
        {draft && (collapsed
          ? <Button icon="pencil" size="compact" onClick={() => setCollapsed(false)}>{t("ta.expand")}</Button>
          : <IconAction icon="minus" label={t("ta.collapse")} onClick={() => setCollapsed(true)} />)}
        <IconAction icon="close" label={t("ta.close")} onClick={() => exit("close")} />
      </header>
      {!collapsed && <>
        <div className="ta-scroll">
          {!draft && <>
            {!tours.length && (
              <div className="ta-empty">
                <span className="ta-emblem"><Icon name="path-preview" size={24} /></span>
                <h3>{t(canEdit ? "ta.empty" : "ta.emptyReader")}</h3>
                {canEdit && <p>{t("ta.intro")}</p>}
              </div>
            )}
            {canEdit && (atLimit ? <p>{t("ta.limit")}</p> : (
              <div className="ta-create">
                <Button icon="plus" variant="primary" onClick={() => open(freshTour(lang))}>{t("ta.create")}</Button>
                {access?.publisher.manage && tours.length > 0 &&
                  <Button icon="agent" onClick={() => setAgent(true)}>{t("td.title")}</Button>}
                {deckTargets.length > 0 && <Button icon="present" disabled={deckTargets.length > 100}
                  onClick={() => open(freshTour(lang, deckTargets))}>{t("ta.deck")}</Button>}
                {deckTargets.length > 100 && <p>{t("ta.deckLimit")}</p>}
              </div>
            ))}
            {access?.publisher.manage && (
              <div className="tf-shortcuts">
                <Button icon="link" size="compact" variant="ghost" onClick={() => setPublishId("")}>
                  {t("pub.manage")}
                </Button>
                <Button icon="comment" size="compact" variant="ghost" onClick={() => setQuestions(true)}>
                  {t("tf.inbox")}
                </Button>
              </div>
            )}
            {tours.map(tour => <div className="ta-route" key={tour.tourId}>
              <h3>{tour.title}</h3>
              {tour.goal && <p>{tour.goal}</p>}
              <div className="ta-strip">
                <span className="ta-meta">{summary(tour)}</span>
                {access?.publisher.publish && <IconAction icon="link" label={t("pub.share", {title:tour.title})}
                  disabled={pending} onClick={() => setPublishId(tour.tourId)} />}
                {canEdit && <>
                  <IconAction icon="trash" label={t("ta.remove", { title: tour.title })} disabled={pending}
                    onClick={() => setConfirm(tour)} />
                  <IconAction icon="pencil" label={t("ta.edit", { title: tour.title })} disabled={pending}
                    onClick={() => open(tour)} />
                </>}
                <IconButton icon="play" label={t("ta.play", { title: tour.title })} variant="secondary"
                  title={t("ta.play", { title: tour.title })} disabled={!tour.order.length || pending}
                  onClick={() => onPlay(tour)} />
              </div>
            </div>)}
          </>}
          {draft && <fieldset className="ta-draft" disabled={pending || !canEdit}>
            <Input size="compact" label={t("ta.title")} required maxLength={120}
              value={draft.title} placeholder={t("ta.titleHint")}
              onChange={e => change({ ...draft, title: e.target.value })}/>
            <Input size="compact" label={t("ta.goal")} maxLength={180}
              value={draft.goal} placeholder={t("ta.goalHint")}
              onChange={e => change({ ...draft, goal: e.target.value })}/>
            <div className="ta-strip ta-step-heading">
              <strong>{t("ta.steps")}</strong>
              <span className="ta-meta">{summary(draft)}</span>
            </div>
            {!draft.order.length && <p>{t("ta.addHelp")}</p>}
            <ol className="ta-list">
              {draft.order.map((id, i) => {
                const item = draft.byId[id]!;
                const missing = issue(item);
                const name = missing === "ta.repair" ? t("ta.missing") : targetName(item.target);
                return <li key={id}>
                  <Button variant="ghost" className="ta-step" aria-current={id === stepId ? "step" : undefined}
                    onClick={() => choose(id)}>
                    <span className="ta-number">{i + 1}</span>
                    <span className="ta-name">
                      <strong className="ta-ellipsis">{item.title.trim() || name}</strong>
                      {item.title.trim() && <span className="ta-meta ta-ellipsis">{name}</span>}
                    </span>
                    {missing && <Icon name="alert" className="ta-danger" label={t(missing, { n: i + 1 })}/>}
                    <span className="ta-meta">{t("ta.duration", { s: item.seconds })}</span>
                  </Button>
                </li>;
              })}
            </ol>
            {step && <div className="ta-form" ref={form}>
              <div className="ta-strip ta-tools">
                <IconAction icon="layer-up" label={t("ta.up")} disabled={!index}
                  onClick={() => { change(moveStep(draft, stepId, -1)); choose(stepId); }} />
                <IconAction icon="layer-down" label={t("ta.down")} disabled={index === draft.order.length - 1}
                  onClick={() => { change(moveStep(draft, stepId, 1)); choose(stepId); }} />
                <IconAction icon="duplicate" label={t("ta.duplicate")} disabled={draft.order.length >= 100}
                  onClick={() => {
                    const next = duplicateStep(draft, stepId);
                    change(next);
                    choose(next.order[index + 1]!);
                  }} />
                <IconAction icon="trash" label={t("ta.deleteStep")} onClick={() => {
                  const next = dropStep(draft, stepId);
                  change(next);
                  choose(next.order[index] ?? next.order[index - 1] ?? "");
                }} />
                <IconAction icon="link" label={t("ta.link")} disabled={dirty || !draft.revision}
                  onClick={() => void onLink(draft, stepId).then(() => setMessage("ta.copied"), () => setMessage("ta.linkFailed"))} />
                <IconAction icon="play" label={t("ta.previewStep")} disabled={Boolean(invalidId)}
                  onClick={() => onPlay(draft, stepId)} />
              </div>
              <div className="ta-step-inputs">
                <Input label={t("ta.stepTitle")} size="compact" maxLength={60} value={step.title}
                  placeholder={targetName(step.target)} onChange={e => edit({ title: e.target.value })}/>
                <Input label={t("ta.seconds")} size="compact" type="number" min={1} max={120} step={1}
                  value={step.seconds || ""} onChange={e => edit({ seconds: e.target.valueAsNumber || 0 })}/>
              </div>
              <Textarea label={t("ta.caption")} rows={2} maxLength={240} value={step.caption}
                placeholder={t("ta.captionHint")} onChange={e => edit({ caption: e.target.value })}/>
              <div className="ta-strip ta-options">
                <Checkbox label={t("ta.showPointer")} checked={Boolean(step.point)}
                  disabled={!step.point && !candidates.length}
                  title={candidates.length ? undefined : t("ta.pointerHint")}
                  onChange={e => edit({ point: e.target.checked ? candidates[0]?.value : undefined })}/>
                <Button size="compact" variant="ghost" icon="cursor" onClick={() => {
                  setReplace(true);
                  requestAnimationFrame(() => targets.current?.scrollIntoView({ block: "nearest" }));
                }}>{t("ta.replace")}</Button>
              </div>
              {step.point && <Select label={t("ta.pointer")} size="compact"
                options={board.readWidget(step.point) ? candidates :
                  [{ value: step.point, label: t("ta.missingPoint"), disabled: true }, ...candidates]}
                value={step.point} onChange={e => edit({ point: e.target.value })}/>}
            </div>}
            <div ref={targets}>
              {draft.order.length < 100 || replace ? <TourTargets {...props}
                replacing={replace ? index + 1 : null} onCancel={() => setReplace(false)} onChoose={add} />
                : <p>{t("ta.limitSteps")}</p>}
            </div>
          </fieldset>}
        </div>
        {(message || invalid) && <div className="ta-notice" role="status">
          {message && <span>{t(message)}</span>}
          {invalid && invalidId && draft && <Button variant="ghost-danger" size="compact" icon="alert"
            onClick={() => choose(invalidId)}>{t(invalid, { n: draft.order.indexOf(invalidId) + 1 })}</Button>}
          {conflict && <div className="ta-strip">
            {draft && !atLimit && <Button size="compact" disabled={Boolean(invalid)}
              onClick={() => save(copyTour(draft, t("ta.copyTitle", { title: draft.title.slice(0, 110) })))}>
              {t("ta.copy")}
            </Button>}
            <Button size="compact" onClick={() => void submit(props.onReload)}>{t(draft ? "ta.reload" : "ta.retry")}</Button>
          </div>}
        </div>}
        {draft && <footer className="ta-foot">
          <Button icon="play" disabled={pending || !draft.order.length || Boolean(invalidId)}
            onClick={() => onPlay(draft)}>{t("ta.preview")}</Button>
          <Button variant="primary" loading={pending} disabled={!canEdit || conflict || Boolean(invalidId)}
            onClick={() => save(draft)}>{t("ta.save")}</Button>
        </footer>}
      </>}
      {confirm && (typeof confirm === "string"
        ? <ConfirmDialog title={t("ta.discardAsk")} confirmLabel={t("ta.discard")} onCancel={() => setConfirm(null)}
            onConfirm={() => confirm === "back" ? open(null) : onClose()} />
        : <ConfirmDialog title={t("ta.removeAsk", { title: confirm.title })} onCancel={() => setConfirm(null)}
            onConfirm={() => void submit(() => props.onDelete(confirm))}>{t("ta.removeBody")}</ConfirmDialog>)}
    </aside>
  );
}
