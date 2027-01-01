import { Button, Icon } from "@remo/ui";
import { deletedUserName } from "../deletedUser";
import { useEdge } from "../edges/canvasEdges";
import { useI18n } from "../i18n";
import type { VoteSession } from "./voteTypes";
import { useSettledReach, type VoteReach } from "./voteReach";

/**
 * The line above the board (ADR-117): that voting runs, the clock and the way into the panel.
 *
 * When every object on the screen is too small to vote for, it says what to do instead of
 * how many votes are left (ADR-366 §5).
 */
export function VoteBar({ session, budget, running, left, pinnedToTimer, meId, reach, onOpen }: {
  session: VoteSession;
  budget: { left: number; total: number };
  running: boolean;
  left: number | null;
  pinnedToTimer: boolean;
  /** Whose screen this is: the leader reads "you lead" instead of their own name. */
  meId: string | null;
  reach: VoteReach;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const edge = useEdge("plate");
  const far = useSettledReach(reach) === "far" && running;
  return (
    <span ref={edge} data-edge="inside" className="vote-board-slot">
      <Button
        variant="secondary"
        className={`vote-board-bar${running ? "" : " ended"}`}
        onClick={onOpen}
      >
        <span className="vote-board-dot" aria-hidden="true" />
        <strong>
          {far
            ? t("facilitation.vote.zoomIn")
            : running ? t("facilitation.vote.barRunning") : t("facilitation.vote.boardEnded")}
        </strong>
        {running ? (
          <>
            {left !== null && <span className="vote-board-clock">{formatClock(left)}</span>}
            {pinnedToTimer && (
              <span className="vote-board-hint">{t("facilitation.vote.withTimer")}</span>
            )}
            {/* The mode without opening the panel: the start form promised it, the
                results will show names (ADR-126). */}
            {!session.anonymous && (
              <span className="vote-board-hint">{t("facilitation.vote.openBar")}</span>
            )}
            {!far && (
              <span>
                {t("facilitation.vote.youHave", {
                  left: budget.left,
                  total: budget.total,
                })}
              </span>
            )}
            {session.createdBy || session.createdByName ? (
              <span className="vote-board-lead">
                {session.createdBy && session.createdBy === meId
                  ? t("facilitation.vote.youLead")
                  : t("facilitation.vote.leadBy", {
                      name: deletedUserName(session.createdByName, t("user.deleted")),
                    })}
              </span>
            ) : null}
          </>
        ) : (
          <span>{t("facilitation.vote.barUnpublished")}</span>
        )}
        <span className="vote-board-go">
          {running ? t("facilitation.vote.manage") : t("facilitation.vote.results")}
          <Icon name="chevron-right" size={14} />
        </span>
      </Button>
    </span>
  );
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
