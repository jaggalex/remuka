import type { CSSProperties } from "react";
import { IconButton } from "@remo/ui";
import { useI18n } from "../i18n";
import type { PlacedChip } from "./chipPlacement";
import { useNumberPress } from "./useNumberPress";

/** From the 24 px of the small counter to a 44 px target. */
const MINI_LIFT = 20;

/**
 * One counter on one object (ADR-119 §4.3, §10.3, ADR-117).
 *
 * Five states, one shape: no votes yet ("0 +"), someone else's votes ("4 +"), my own
 * vote ("1 · ваш − +", accent plate), no votes left in my budget ("+" disabled with the
 * reason), and a session that has ended (the number and the word "итог", no controls —
 * the count stays until the results are published).
 *
 * The sum and my own vote are never mixed: the number is the aggregate the server sent,
 * the caption names my part in words. Screen readers hear the same split through the
 * group's name ("Голосов за объект: 5. Ваш голос: 1"), while the buttons name the object
 * they act on.
 *
 * `placeChip` gives the form and the bottom-right corner, so the chip never leaves its
 * object, never covers a connector's label, a neighbour or a comment pin, and the object
 * under it never moves. It hangs from that corner: a longer number grows to the left.
 *
 * On an object too small on screen for the full counter, the compact form keeps the number
 * and one button — "+" to vote, or "−" on my own vote — and drops the words (ADR-235): a
 * counter must not hide what it counts, and voting from an overview must still work. On a
 * smaller one the number is the button: a press gives my vote, the next takes it back; on an
 * object smaller than a target only the number is left (ADR-366 §5).
 */
export function VoteChip({
  id,
  place,
  votes,
  mine,
  running,
  remaining,
  busy,
  label,
  viewport,
  onVote,
  onWithdraw,
}: {
  id: string;
  /** The form and the corner `placeChip` chose for this frame. */
  place: PlacedChip;
  votes: number;
  mine: boolean;
  running: boolean;
  remaining: number;
  busy: boolean;
  /** The object's name, for the buttons and the tooltips. */
  label: string;
  viewport: { width: number; height: number };
  onVote: (id: string) => void;
  onWithdraw: (id: string) => void;
}) {
  const { t } = useI18n();
  const state = !running
    ? "ended"
    : mine
      ? "mine"
      : remaining === 0
        ? "limit"
        : votes > 0
          ? "others"
          : "none";
  const full = place.form === "full";
  const compact = !full;
  const number = running && place.form === "count";
  const buttons = running && place.form !== "bare";
  /** Why the "+" cannot be used — the reason stays the same while a request is in flight. */
  const blocked = mine
    ? t("facilitation.vote.alreadyVoted")
    : remaining === 0
      ? t("facilitation.vote.noVotesLeft")
      : null;

  /** A refused press keeps its reason in reach, and a drag that starts here still works. */
  const refused = Boolean(blocked) && !(compact && mine);
  const press = useNumberPress(() => {
    if (!refused && !busy) (mine ? onWithdraw : onVote)(id);
  });

  const give = {
    icon: "plus", size: "compact", className: "vote-chip-button plus",
    label: t("facilitation.vote.voteOn", { name: label }),
    title: blocked ?? t("facilitation.vote.vote"),
  } as const;
  const take = {
    icon: "minus", size: "compact", className: "vote-chip-button minus",
    label: t("facilitation.vote.withdrawOn", { name: label }),
    title: t("facilitation.vote.withdraw"),
  } as const;

  const aria = !running
    ? t("facilitation.vote.chipResult", { n: votes })
    : mine
      ? `${t("facilitation.vote.chipVotes", { n: votes })}. ${t("facilitation.vote.chipMyVote", { n: 1 })}`
      : t("facilitation.vote.chipVotes", { n: votes });

  return (
    <div
      role="group"
      aria-label={aria}
      className={`vote-chip ${state}${compact ? " compact" : ""}${compact && place.form !== "compact" ? ` ${place.form}` : ""}`}
      style={{
        right: viewport.width - place.right,
        bottom: viewport.height - place.bottom,
        // How far a finger's target may grow over the counter and stay on the object.
        "--vote-chip-lift": `${Math.max(0, Math.min(MINI_LIFT, place.above))}px`,
      } as CSSProperties}
    >
      {/* The key changes with the count, so the "click" animation replays on every new vote (ADR-265). */}
      <span key={votes} className="vote-chip-count" aria-hidden="true">
        {votes}
      </span>
      {!compact && running && mine && (
        <span className="vote-chip-caption" aria-hidden="true">
          {t("facilitation.vote.chipMine")}
        </span>
      )}
      {!compact && !running && (
        <span className="vote-chip-caption" aria-hidden="true">
          {t("facilitation.vote.total")}
        </span>
      )}
      {buttons && mine && !compact && <IconButton key="minus" {...take} disabled={busy} onClick={() => onWithdraw(id)} />}
      {/* One element in every form: a zoom under the finger or the focus must not lose it. */}
      {buttons && (
        <IconButton
          key="vote"
          {...(compact && mine ? take : give)}
          {...(number
            ? { ...press, "aria-disabled": refused || undefined }
            : { disabled: busy || refused, onClick: () => (compact && mine ? onWithdraw : onVote)(id) })}
        />
      )}
    </div>
  );
}
