import { useMemo, useState } from "react";
import { formatRemaining, type Widget } from "@remo/model";
import { Badge, Banner, Button, ConfirmDialog, IconButton } from "@remo/ui";
import type { VoteSession } from "./voteTypes";
import { useI18n } from "../i18n";
import { boardObjectBounds } from "../boardObjectBounds";
import { objectLabel } from "./voteLabels";
import { useVoteReach, type VoteReach } from "./voteReach";
import { barWidth, maxVotes, totalVotes, voteBudget, voteRows } from "./voteModel";

/** Words for the way a vote is given at the zoom of the board (ADR-366 §5). */
const BUDGET = {
  plus: "facilitation.vote.myBudget",
  number: "facilitation.vote.budgetNumber",
  far: "facilitation.vote.budgetFar",
} as const satisfies Record<VoteReach, string>;

/**
 * Running a session (ТЗ §4.3, ADR-117).
 *
 * Three numbers answer "how are we doing", the list keeps the full scope — including
 * objects that are off screen — and the only vote controls are on the board itself.
 * «+1 мин» and «Завершить сейчас…» are two different acts with two different weights:
 * the second one closes the session for everyone, so it asks first.
 *
 * An open session says so in words for the whole run, before the first vote and after
 * it: the board will see what each person voted for (ADR-126). An anonymous one keeps
 * the sentence it always had.
 */
export function VoteManage({
  session,
  widgets,
  wasDeleted,
  canFacilitate,
  busy,
  left,
  pinnedToTimer,
  onExtend,
  onEnd,
  onReveal,
  onRevealSession,
}: {
  session: VoteSession;
  widgets: Widget[];
  wasDeleted: (id: string) => boolean;
  canFacilitate: boolean;
  busy: boolean;
  left: number | null;
  pinnedToTimer: boolean;
  onExtend: () => void;
  onEnd: () => void;
  onReveal: (objectId: string) => void;
  onRevealSession: (ids: readonly string[]) => void;
}) {
  const { t, count, typeName } = useI18n();
  const reach = useVoteReach();
  const [confirmEnd, setConfirmEnd] = useState(false);
  const byId = useMemo(() => new Map(widgets.map(widget => [widget.id, widget])), [widgets]);
  const revealable = useMemo(() => {
    // Placement and line routing affect the final bounds. A missing endpoint means
    // there are no bounds even when the connector record still exists in the room.
    return new Set(session.objectIds.filter(id => boardObjectBounds([id], key => byId.get(key), {})));
  }, [byId, session.objectIds]);
  const rows = voteRows(session);
  const budget = voteBudget(session, wasDeleted);
  const peak = maxVotes(rows);
  const label = (id: string) =>
    objectLabel(id, byId.get(id), {
      typeName,
      unnamed: (tail) => t("facilitation.vote.unnamed", { name: tail }),
    });

  const params = [
    // The same total as in the banner below: one panel never names two numbers of votes.
    `${count("dsVotes", budget.total)} ${t("facilitation.vote.perPerson")}`,
    session.anonymous
      ? t("facilitation.vote.anonymousShort")
      : t("facilitation.vote.openWord"),
    ...(session.createdByName ? [t("facilitation.vote.leadBy", { name: session.createdByName })] : []),
    ...(pinnedToTimer ? [t("facilitation.vote.endsWithTimer")] : []),
  ].join(" · ");

  return (
    <section className="vote-session" aria-label={t("facilitation.vote.manage")}>
      <p className="vote-params">{params}</p>

      {/**
       * Consent, in words, for as long as the session runs — including before the first
       * vote. The same sentence the start form promised, so the two never disagree
       * (ADR-126).
       */}
      {session.anonymous ? (
        <p className="vote-note">{t("facilitation.vote.anonymousNote")}</p>
      ) : (
        <Banner tone="warning" icon="eye">
          {t("facilitation.vote.openNote")}
        </Banner>
      )}

      <div className="vote-stats">
        <div className="vote-stat">
          <span className="vote-stat-value">{left === null ? "—" : formatRemaining(left)}</span>
          <span className="vote-stat-label">{t("facilitation.vote.leftTime")}</span>
        </div>
        <div className="vote-stat">
          <span className="vote-stat-value">{session.voters}</span>
          <span className="vote-stat-label">{t("facilitation.vote.votedCount")}</span>
        </div>
        <div className="vote-stat">
          <span className="vote-stat-value">{totalVotes(rows)}</span>
          <span className="vote-stat-label">{t("facilitation.vote.castCount")}</span>
        </div>
      </div>

      <Banner tone="info" icon="vote">
        {t(BUDGET[reach], { left: budget.left, total: budget.total })}
      </Banner>
      <Button className="vote-reveal-session" variant="secondary" disabled={revealable.size === 0}
        onClick={() => onRevealSession(session.objectIds)}>
        {t("facilitation.vote.showSession")}
      </Button>

      <h4 className="vote-subheading">
        {t("facilitation.vote.objects")}
        <Badge tone="neutral" count={session.objectIds.length} />
      </h4>
      <ul className="vote-list">
        {rows.map((row) => (
          <li key={row.objectId}>
            <span className="vote-label">{label(row.objectId)}</span>
            <span className="vote-row-bar" aria-hidden="true">
              <span style={{ width: barWidth(row, peak) }} />
            </span>
            <span className="vote-count">{row.votes}</span>
            <IconButton
              icon="eye"
              label={`${t("facilitation.vote.showOnBoard")}: ${label(row.objectId)}`}
              size="compact"
              disabled={busy || !revealable.has(row.objectId)}
              onClick={() => onReveal(row.objectId)}
            />
          </li>
        ))}
      </ul>

      {canFacilitate && (
        <div className="vote-actions-row">
          <Button variant="secondary" size="compact" disabled={busy} onClick={onExtend}>
            {t("facilitation.vote.extend")}
          </Button>
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => setConfirmEnd(true)}
          >
            {t("facilitation.vote.endNow")}
          </Button>
        </div>
      )}

      {confirmEnd && (
        <ConfirmDialog
          title={t("facilitation.vote.endConfirmTitle")}
          confirmLabel={t("facilitation.vote.endConfirmAction")}
          tone="accent"
          loading={busy}
          onCancel={() => setConfirmEnd(false)}
          onConfirm={() => {
            setConfirmEnd(false);
            onEnd();
          }}
        >
          {t("facilitation.vote.endConfirmBody")}
        </ConfirmDialog>
      )}
    </section>
  );
}
