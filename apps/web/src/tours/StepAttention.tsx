import { canReveal } from "./takeTargets";
import type { BoardDocument } from "@remo/doc";
import { Button, Checkbox, Select, Textarea } from "@remo/ui";
import { useI18n } from "../i18n";
import type { ReviewIssue, TourAccent, TourStep } from "../tourTypes";
import { useTargetLabels } from "./TourTargets";

export function StepAttention({
  focusTake,
  board,
  step,
  issues,
  checked,
  onCheck,
  onPreview,
  onEdit,
  selectedId,
  needsCopy,
  atLimit,
}: {
  focusTake: boolean;
  board: BoardDocument;
  step: TourStep;
  issues: ReviewIssue[];
  checked: ReviewIssue[];
  onCheck: (issue: ReviewIssue, value: boolean) => void;
  onPreview: (offsetMs: number) => void;
  onEdit: (patch: Partial<TourStep>) => void;
  selectedId?: string;
  needsCopy: boolean;
  atLimit: boolean;
}) {
  const { t } = useI18n();
  const { widgetName } = useTargetLabels(board);
  const choice = selectedId ?? (step.target.kind === "widget" ? step.target.widgetId : step.point);
  const selected = choice ? board.readWidget(choice) : null;
  const candidate =
    selected &&
    ["frame", "sticky_note", "text", "shape", "connector"].includes(selected.type) &&
    !selected.layout &&
    !selected.fileId &&
    !(selected.parentId && board.readWidget(selected.parentId)?.layout)
      ? selected
      : null;
  const accents = step.accents ?? [];
  const captions = step.captions ?? [];
  const revealAllowed = (target: NonNullable<typeof candidate>, cue: TourAccent) =>
    canReveal(target, accents.slice(0, accents.indexOf(cue)), { get: (id) => board.readWidget(id) ?? undefined });
  const valid =
    Number.isInteger(step.seconds * 10) &&
    step.seconds >= 1 &&
    step.seconds <= 120 &&
    [...accents, ...captions].every((item) => item.endMs <= Math.round(step.seconds * 1000));
  const allowed = step.target.kind !== "cell";
  function bind(cue?: TourAccent) {
    if (!candidate) return;
    const id = crypto.randomUUID();
    const next: TourAccent = {
      id,
      startMs: cue?.startMs ?? 0,
      endMs: cue?.endMs ?? Math.round(step.seconds * 1000),
      anchor: { kind: "widget", widgetId: candidate.id },
      effect: cue?.effect === "reveal" && !revealAllowed(candidate, cue) ? "outline" : (cue?.effect ?? "outline"),
    };
    onEdit({
      accents: cue ? accents.map((item) => (item === cue ? next : item)) : [next],
      captions: captions.map((c) => (cue && c.linkedAccentId === cue.id ? { ...c, linkedAccentId: id } : c)),
    });
  }
  function remove(cue: TourAccent) {
    onEdit({
      accents: accents.filter((item) => item !== cue),
      captions: captions.map((c) => {
        if (c.linkedAccentId !== cue.id) return c;
        const { linkedAccentId: _link, ...caption } = c;
        return caption;
      }),
    });
  }
  return (
    <>
      {issues.map((issue) => {
        const cue = accents.find((item) => item.id === issue.accentId);
        const at = (cue?.startMs ?? 0) / 1000;
        return (
          <div className="ta-options" key={issue.key}>
            <Button
              disabled={!valid}
              size="compact"
              icon="play"
              variant="ghost"
              onClick={() => onPreview(at * 1000)}
            >
              {t(
                issue.status === "repair"
                  ? "ta.checkRepair"
                  : issue.status === "manual"
                    ? "ta.checkManual"
                    : "ta.changed",
                { s: at },
              )}
            </Button>
            {issue.status === "changed" && (
              <Checkbox
                label={t("ta.checked")}
                checked={checked.some((x) => x.key === issue.key && x.digest === issue.digest)}
                onChange={(e) => onCheck(issue, e.target.checked)}
              />
            )}
          </div>
        );
      })}
      {(allowed || accents.length > 0) && (
        <details
          className="ta-attention"
          open={
            focusTake || issues.some((x) => x.status === "repair") || accents.some((a) => !a.anchor) || undefined
          }
        >
          <summary>{t("ta.emphasis")}</summary>
          <div className="ta-form">
            {!accents.length && (
              <>
                <p className="ta-meta">{t(needsCopy ? "ta.tryCopy" : "ta.teamOnly")}</p>
                <Button
                  size="compact"
                  disabled={!valid || !candidate || (needsCopy && atLimit)}
                  onClick={() => bind()}
                >
                  {candidate ? t("ta.highlight", { name: widgetName(candidate) }) : t("ta.selectObject")}
                </Button>
                {needsCopy && atLimit && <p>{t("ta.limit")}</p>}
              </>
            )}
            {accents.map((cue) => {
              const target = cue.anchor?.kind === "widget" ? board.readWidget(cue.anchor.widgetId) : null;
              const label = target
                ? widgetName(target)
                : t(cue.anchor?.kind === "region" ? "ta.rect" : "ta.missing");
              const effects: TourAccent["effect"][] = ["outline", "dim", "blur"];
              if (target && revealAllowed(target, cue)) effects.push("reveal");
              const linked = captions.find((c) => c.linkedAccentId === cue.id);
              const free = !captions.some((c) => c.startMs < cue.endMs && c.endMs > cue.startMs);
              return (
                <div key={cue.id}>
                  {cue.anchor && (
                    <Select
                      label={label + " · " + t("ta.duration", { s: cue.startMs / 1000 })}
                      size="compact"
                      value={cue.effect}
                      options={effects.map((value) => ({ value, label: t(`ta.fx.${value}`) }))}
                      onChange={(e) =>
                        onEdit({
                          accents: accents.map((a) =>
                            a === cue ? { ...a, effect: e.target.value as TourAccent["effect"] } : a,
                          ),
                        })
                      }
                    />
                  )}
                  {(linked || (free && captions.length < 40)) && (
                    <Textarea
                      label={t("tr.caption")}
                      rows={1}
                      maxLength={240}
                      value={linked?.text ?? ""}
                      onChange={(e) => {
                        const text = e.target.value;
                        const rest = captions.filter((c) => c !== linked);
                        if (text)
                          rest.push({
                            id: linked?.id ?? crypto.randomUUID(),
                            startMs: cue.startMs,
                            endMs: cue.endMs,
                            text,
                            linkedAccentId: cue.id,
                          });
                        onEdit({ captions: rest.sort((a, b) => a.startMs - b.startMs) });
                      }}
                    />
                  )}
                  <div className="ta-options">
                    {allowed && candidate && candidate.id !== target?.id && (
                      <Button variant="ghost" size="compact" onClick={() => bind(cue)}>
                        {t("ta.rebind", { name: widgetName(candidate) })}
                      </Button>
                    )}
                    <Button size="compact" variant="ghost-danger" onClick={() => remove(cue)}>
                      {t("ta.unmark")}
                    </Button>
                  </div>
                </div>
              );
            })}
            {captions.map((c) => (
              <div key={c.id}>
                {!c.linkedAccentId && (
                  <Textarea
                    label={t("ta.duration", { s: c.startMs / 1000 })}
                    rows={1}
                    maxLength={240}
                    value={c.text}
                    onChange={(e) =>
                      onEdit({
                        captions: captions.map((item) => (item === c ? { ...c, text: e.target.value } : item)),
                      })
                    }
                  />
                )}
                {!c.linkedAccentId && (
                  <Button
                    variant="ghost-danger"
                    size="compact"
                    onClick={() => onEdit({ captions: captions.filter((item) => item !== c) })}
                  >
                    {t("tr.removeText")}
                  </Button>
                )}
                <Button
                  disabled={!valid}
                  size="compact"
                  variant="ghost"
                  icon="play"
                  onClick={() => onPreview(c.startMs)}
                >
                  {t("ta.duration", { s: c.startMs / 1000 })} · {c.text}
                </Button>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
