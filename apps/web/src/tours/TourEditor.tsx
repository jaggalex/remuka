import { TimelineEditor } from "./TimelineEditor";
import type { History } from "./montage";
import { TourRecorder } from "./TourRecorder";
import { writeTour } from "./tourWire";
import type { Camera } from "@remo/canvas";
import type { Viewport } from "./geometry";
import { StepAttention } from "./StepAttention";
import { DraftTask } from "./DraftTask";
import { FeedbackPanel } from "./FeedbackPanel";
import { TourAccess } from "./TourAccess";
import { Publisher } from "./Publisher";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button, Checkbox, ConfirmDialog, Icon, IconButton, Input, Select, Textarea, type IconName } from "@remo/ui";
import { useI18n, type TranslationKey } from "../i18n";
import type { ReviewIssue, Tour, TourStep, TourTarget } from "../tourTypes";
import { targetExists } from "./geometry";
import { changeDuration, copyTour, dropStep, duplicateStep, freshTour, moveStep, newStep, replaceStep, tourDuration } from "./authorDraft";
import { TourTargets, useTargetLabels } from "./TourTargets";

export interface TourEditorProps {
  board: BoardDocument;
  camera: Camera;
  viewport: Viewport;
  visible: boolean;
  widgets: Widget[];
  selectedIds: readonly string[];
  tours: Tour[];
  canEdit: boolean;
  selection: TourTarget | null;
  viewportTarget: TourTarget;
  deckTargets: TourTarget[];
  onSave: (tour: Tour, reviewed?: ReviewIssue[]) => Promise<Tour>;
  onDelete: (tour: Tour) => Promise<void>;
  onReload: () => Promise<void>;
  onPlay: (tour: Tour, startId?: string, offsetMs?: number, autoplay?: boolean) => void;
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
  const [checked, setChecked] = useState<ReviewIssue[]>([]);
  const [montage, setMontage] = useState(false);
  const [savedHistory, setHistory] = useState<{ index: number; history: History }>();
  const [recording, setRecording] = useState(false);
  const [undo, setUndo] = useState<{draft:Tour; stepId:string; dirty:boolean} | null>(null);
  const [focusTake,setFocusTake] = useState(false);
  useEffect(()=>{
    if ((recording || montage) && (!canEdit || !access?.timingEnabled)) {
      setRecording(false);
      setMontage(false);
      setMessage("ta.denied");
    }
  },[recording,montage,canEdit,access?.timingEnabled]);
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
  const ordinary = tours.filter(tour => tour.schema === 1);
  const editingTimed = draft?.schema === 2;
  useEffect(() => {
    if (!editingTimed) return;
    let timer: number;
    const off = board.subscribe(() => {
      if (!root.current?.getClientRects().length) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void props.onReload().catch(() => setMessage("ta.failed")), 750);
    });
    return () => { window.clearTimeout(timer); off(); };
  }, [board, editingTimed, props.onReload]);
  const issues = draft && access?.reviews[draft.tourId] || [];
  const atLimit = tours.length >= 20;
  const issue = (item: TourStep) => !targetExists(board, item.target) ? "ta.repair"
    : item.captions?.some(c => !c.text.trim()) ? "tr.blank"
    : item.point && !board.readWidget(item.point) ? "ta.repairPoint" : item.durationMs !== undefined
      ? !Number.isInteger(item.seconds * 10) || item.seconds < 1 || item.seconds > 120 ||
          [...item.accents ?? [], ...item.captions ?? []].some(c => c.endMs > item.durationMs!)
        ? "ta.shortStep" : null
      : !validTime(item.seconds) ? "ta.invalidTime" : null;
  const invalidId = draft?.order.find(id => issue(draft.byId[id]!));
  const invalid = invalidId && draft ? issue(draft.byId[invalidId]!) : null;

  function open(tour: Tour | null) {
    setDraft(tour);
    setHistory(undefined);
    setUndo(null);
    setFocusTake(false);
    setChecked([]);
    setStepId(tour?.order[0] ?? "");
    setDirty(Boolean(tour && !tour.revision && tour.order.length));
    setMessage(null);
    setReplace(false);
    setCollapsed(false);
    setConfirm(null);
  }

  // Focus the new pane before paint. A later animation frame can steal
  // focus from someone who has already moved from the title to the goal.
  const highlightCopy = useRef<string | null>(null);
  const editingId = draft?.tourId;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    if (highlightCopy.current === editingId) {
      highlightCopy.current = null;
      el.querySelector<HTMLElement>(".ta-attention select, .ta-attention [role=combobox]")?.focus();
      return;
    }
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
      if (montage || recording || event.key !== "Escape" || !root.current?.getClientRects().length || confirm) return;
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
    if (!dirty && !recording && !montage) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, recording, montage]);

  function change(tour: Tour) {
    setUndo(null);
    setDirty(true);
    setDraft(tour);
    if (!conflict) setMessage(null);
  }

  function choose(id: string) {
    setFocusTake(false);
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
      if (draft.schema === 2) item.durationMs = item.seconds * 1000;
      change({ ...draft, order: [...draft.order, item.stepId], byId: { ...draft.byId, [item.stepId]: item } });
      choose(item.stepId);
    }
  }

  function edit(patch: Partial<TourStep>) {
    if (!draft || !step) return;
    // Only a seconds-field edit should resize existing cues. A take supplies its own track.
    if (draft.schema === 2 && patch.seconds !== undefined && patch.durationMs === undefined) {
      patch = changeDuration(step, patch.seconds);
    }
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
      if (code === "review") {
        setChecked([]);
        setMessage("ta.checkAgain");
        void props.onReload().catch(() => setMessage("ta.failed"));
        return;
      }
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
    const reviewed = checked.filter(x =>
      issues.some(i => i.key === x.key && i.status === "changed" && i.digest === x.digest) &&
      draft?.tourId === tour.tourId && tour.byId[x.stepId] &&
      (!x.accentId || tour.byId[x.stepId]!.accents?.some(cue => cue.id === x.accentId)));
    const command = {action:"save",requestId:crypto.randomUUID(),tour:writeTour(tour),
      ...(reviewed.length ? {reviewed:reviewed.map(({key,digest})=>({key,digest}))} : {})};
    if (new TextEncoder().encode(JSON.stringify(command)).length > 256 * 1024) {
      setMessage("tr.large");
      return;
    }
    void submit(() => props.onSave({ ...tour, title: tour.title.trim() }, reviewed));
  }

  function setAttention(patch: Partial<TourStep>) {
    if (!draft || !step) return;
    if (draft.schema === 2) return edit(patch);
    // A first timed edit must not strand the author's publishable route.
    const next = draft.revision ? copyTour(draft, t("ta.copyTitle", { title: draft.title.slice(0, 110) })) : { ...draft };
    if (draft.revision) highlightCopy.current = next.tourId;
    const id = next.order[index]!;
    const item = next.byId[id]!;
    change({ ...next, schema: 2, byId: { ...next.byId, [id]: { ...item, ...patch, stepId:id, durationMs:patch.durationMs ?? Math.round(item.seconds * 1000) } } });
    setStepId(id);
  }

  const recorderOpen = recording && canEdit && access?.timingEnabled && draft && step;
  useLayoutEffect(()=>{
    if (!recording && focusTake) {
      form.current?.scrollIntoView({block:"nearest"});
      const first = form.current?.querySelector<HTMLElement>(".ta-attention textarea, .ta-attention select");
      (first ?? form.current?.querySelector<HTMLButtonElement>(".tr-undo"))?.focus();
    }
  },[recording,focusTake]);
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
    return <DraftTask key={access.boardId} boardId={access.boardId} tours={ordinary} board={board}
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
    <>
    {montage && canEdit && access?.timingEnabled && draft && step && <TimelineEditor {...props}
      tour={draft} index={index} history={savedHistory?.index===index ? savedHistory.history : undefined}
      close={history=>{
        if (history && history.current.tour !== draft) {
          const current = history.current.tour;
          const copy = draft.schema===1 && draft.revision;
          const next = copy ? copyTour(current, t("ta.copyTitle",{title:current.title.slice(0,110)})) : current;
          change(next);
          choose(next.order[index]!);
          setHistory(copy ? undefined : {index,history});
        }
        setMontage(false);
      }}/>}
    {recorderOpen && <TourRecorder step={recorderOpen} tour={draft!} board={board} widgets={props.widgets}
      camera={props.camera} viewport={props.viewport} visible={props.visible}
      onCancel={()=>setRecording(false)} onPlay={onPlay}
      onAccept={result=>{
        setAttention({durationMs:result.durationMs,seconds:result.seconds,captions:result.captions,accents:result.accents});
        setUndo({draft:draft!,stepId,dirty});
        setFocusTake(true);
        setRecording(false);
      }}/>}
    <aside style={recorderOpen || montage ? { display:"none" } : undefined} className={"tour-editor" + (collapsed ? " is-collapsed" : "")}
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
                {access?.publisher.manage && ordinary.length > 0 &&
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
              {tour.schema === 2 && <p className="ta-meta">{t(access?.publicTimingEnabled ? "ta.timed" : "ta.teamOnly")}</p>}
              {Boolean(access?.reviews[tour.tourId]?.length) && <p className="ta-danger">
                {t("ta.toReview", { n: access!.reviews[tour.tourId]!.length })}</p>}
              {tour.goal && <p>{tour.goal}</p>}
              <div className="ta-strip">
                <span className="ta-meta">{summary(tour)}</span>
                {access?.publisher.publish && (tour.schema === 1 || access.publicTimingEnabled) && <IconAction icon="link" label={t("pub.share", {title:tour.title})}
                  disabled={pending} onClick={() => setPublishId(tour.tourId)} />}
                {canEdit && <>
                  <IconAction icon="trash" label={t("ta.remove", { title: tour.title })} disabled={pending}
                    onClick={() => setConfirm(tour)} />
                  <IconAction icon="duplicate" label={t("ta.duplicateTour", { title: tour.title })}
                    disabled={pending || atLimit || (tour.schema === 2 && !access?.timingEnabled)}
                    onClick={() => open(copyTour(tour, t("ta.copyTitle", { title: tour.title.slice(0, 110) })))} />
                  <IconAction icon="pencil" label={t("ta.edit", { title: tour.title })}
                    disabled={pending || (tour.schema === 2 && !access?.timingEnabled)}
                    onClick={() => open(tour)} />
                </>}
                <IconButton icon="play" label={t("ta.play", { title: tour.title })} variant="secondary"
                  title={t("ta.play", { title: tour.title })} disabled={!tour.order.length || pending}
                  onClick={() => onPlay(tour)} />
              </div>
            </div>)}
          </>}
          {draft && <fieldset className="ta-draft" disabled={pending || !canEdit || (draft.schema === 2 && !access?.timingEnabled)}>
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
                    {!missing && issues.some(x => x.stepId === id) && <Icon name="alert" label={t("ta.emphasis")} />}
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
                <Input label={t("ta.seconds")} size="compact" type="number" min={1} max={120} step={draft.schema === 2 ? 0.1 : 1}
                  value={step.seconds || ""} onChange={e => edit({ seconds: e.target.valueAsNumber || 0 })}/>
              </div>
              <Textarea label={t("ta.caption")} rows={2} maxLength={240} value={step.caption}
                placeholder={t("ta.captionHint")} onChange={e => edit({ caption: e.target.value })}/>
              {access?.timingEnabled && step.target.kind!=="cell" && <>
                <Button size="compact" icon="play" disabled={Boolean(issue(step) || (draft.schema===1 && draft.revision && atLimit))}
                  onClick={()=>setRecording(true)}>{t("tr.record")}</Button>
                {draft.schema===1 && draft.revision && <span className="ta-meta">{t(atLimit?"ta.limit":"ta.tryCopy")}</span>}
              </>}
              {access?.timingEnabled && <Button size="compact"
                disabled={Boolean((draft.schema===1 && draft.revision && atLimit) || !step.seconds || step.seconds>120)}
                onClick={()=>setMontage(true)}>{t("tm.open")}</Button>}
              {undo && <Button className="tr-undo" size="compact" variant="ghost" onClick={()=>{
                setDraft(undo.draft);
                setDirty(undo.dirty);
                setFocusTake(false);
                setUndo(null);
                choose(undo.stepId);
              }}>{t("tr.undo")}</Button>}
              {access?.timingEnabled && <StepAttention focusTake={focusTake} step={step} board={board} needsCopy={Boolean(draft.revision && draft.schema === 1)}
                selectedId={selectedIds.length === 1 ? selectedIds[0] : undefined} atLimit={atLimit}
                issues={issues.filter(i => i.stepId === stepId && (!i.accentId || step.accents?.some(a => a.id === i.accentId)))}
                checked={checked} onEdit={setAttention} onPreview={offset => onPlay(draft, stepId, offset)}
                onCheck={(entry, value) => {
                  setDirty(true);
                  setChecked(current => [...current.filter(x => x.key !== entry.key), ...(value ? [entry] : [])]);
                }} />}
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
              onClick={() => {
                // Keep this exact copy for a retry if the server committed but its reply was lost.
                const copy = copyTour(draft, t("ta.copyTitle", { title: draft.title.slice(0,110) }));
                open(copy);
                save(copy);
              }}>
              {t("ta.copy")}
            </Button>}
            <Button size="compact" onClick={() => void submit(props.onReload)}>{t(draft ? "ta.reload" : "ta.retry")}</Button>
          </div>}
        </div>}
        {draft && <footer className="ta-foot">
          <Button icon="play" disabled={pending || !draft.order.length || Boolean(invalidId)}
            onClick={() => onPlay(draft)}>{t("ta.preview")}</Button>
          <Button variant="primary" loading={pending} disabled={!canEdit || conflict || Boolean(invalidId) || (draft.schema === 2 && !access?.timingEnabled)}
            onClick={() => save(draft)}>{t("ta.save")}</Button>
        </footer>}
      </>}
      {confirm && (typeof confirm === "string"
        ? <ConfirmDialog title={t("ta.discardAsk")} confirmLabel={t("ta.discard")} onCancel={() => setConfirm(null)}
            onConfirm={() => confirm === "back" ? open(null) : onClose()} />
        : <ConfirmDialog title={t("ta.removeAsk", { title: confirm.title })} onCancel={() => setConfirm(null)}
            onConfirm={() => void submit(() => props.onDelete(confirm))}>{t("ta.removeBody")}</ConfirmDialog>)}
    </aside>
    </>
  );
}
