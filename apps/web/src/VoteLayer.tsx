import { useMemo } from "react";
import type { Camera, KanbanLayout } from "@remo/canvas";
import type { Widget } from "@remo/model";
import { Button, Icon } from "@remo/ui";
import type { VoteSession } from "./api";
import { placementOfCard } from "./canvasGeometry";
import { useI18n } from "./i18n";
import { deletedUserName } from "./deletedUser";
import { useNow } from "./useNow";
import {
  CHIP_VIEWPORT_MARGIN,
  chipShapes,
  connectorLabelBoxes,
  intersects,
  pinBox,
  placeChip,
  screenBox,
  votedObjects,
} from "./vote/chipPlacement";
import { useCommentPins } from "./commentPins";
import { useCanvasEdges, useEdge } from "./edges/canvasEdges";
import { useCoarsePointer } from "./useCoarsePointer";
import { VoteChip } from "./vote/VoteChip";
import { objectLabel } from "./vote/voteLabels";
import { sameDeadline } from "./vote/voteModel";

/**
 * Voting on the board itself (ADR-117).
 *
 * The panel manages a session; voting happens where the objects are. Every object in
 * scope carries a counter chip anchored to its bottom-right corner, and one line above
 * the board says how it is going and opens the panel. The line is the only counter above
 * the canvas: the panel speaks about the quota in words, never as a second number.
 *
 * The chip never counts votes: it renders the server aggregate and asks the app to cast
 * or withdraw one. When the clock reaches zero the controls go away at once — a vote cast
 * against an ended session is refused by the server, and the board must not offer it.
 * An ended session keeps its numbers on the objects until the results are published.
 *
 * The bar also names the mode of an open session: the results will show who voted, and a
 * participant who never opens the panel still learns it before voting (ADR-126).
 */
export function VoteLayer({
  session,
  widgets,
  layouts,
  camera,
  viewport,
  busy,
  offset,
  timerEndsAt,
  meId,
  labels,
  onVote,
  onWithdraw,
  onOpen,
}: {
  session: VoteSession | null;
  widgets: Widget[];
  layouts: Map<string, KanbanLayout>;
  camera: Camera;
  viewport: { width: number; height: number };
  busy: boolean;
  offset: number;
  /** The board's shared timer, when it runs: a session pinned to it ends with it. */
  timerEndsAt: string | null;
  /** Whose screen this is: the leader reads "you lead" instead of their own name. */
  meId: string | null;
  /** How the board draws connector labels: the chip must not cover one. */
  labels: { fontFamily: string; stubMax: number; stubRatio: number };
  onVote: (objectId: string) => void;
  onWithdraw: (objectId: string) => void;
  onOpen: () => void;
}) {
  const { t, typeName } = useI18n();
  const live = session?.state === "open";
  const now = useNow(live, session?.endsAt ?? "");
  const clock = now + offset;
  const left = session?.endsAt ? Math.max(0, new Date(session.endsAt).getTime() - clock) : null;
  /** The floating rail owns this strip; a chip never slides under it. */
  const railReserve = useMemo(() => {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue("--toolbar-width")
      .trim();
    return (Number.parseFloat(raw) || 48) + 12;
  }, []);
  const running = Boolean(session) && live && (left === null || left > 0);
  /** An ended session stays on the bar until its results are published. */
  const showResult = Boolean(session) && !running && !session?.publishedAt;
  const pinnedToTimer = sameDeadline(session?.endsAt ?? null, timerEndsAt);

  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);

  /** A session is on screen: a running one, or an ended one whose results are pending. */
  const visible = Boolean(session) && (running || showResult);

  /** A card is drawn where its kanban put it, not where it was created (ADR-113). */
  const resolve = useMemo(() => {
    return (id: string): Widget | undefined => {
      const widget = byId.get(id);
      if (!widget) return undefined;
      const card = widget.type === "card" ? placementOfCard(layouts, widget.id) : null;
      return card ? { ...widget, ...card } : widget;
    };
  }, [byId, layouts]);

  /**
   * Connector labels in world units, measured once per document rather than once per
   * camera frame: a pan must not re-measure every label on the board.
   */
  const labelWorld = useMemo(
    () =>
      visible
        ? connectorLabelBoxes({
            widgets,
            resolve,
            stubs: { max: labels.stubMax, ratio: labels.stubRatio },
            fontFamily: labels.fontFamily,
          })
        : [],
    [visible, widgets, resolve, labels.stubMax, labels.stubRatio, labels.fontFamily],
  );

  /** The voted objects and what overlaps them: counted on a change of the document only. */
  const objectIds = session?.objectIds;
  const voted = useMemo(
    () => (visible && objectIds ? votedObjects(objectIds, widgets, resolve) : new Map()) as ReturnType<typeof votedObjects>,
    [visible, objectIds, widgets, resolve],
  );
  const touch = useCoarsePointer();
  const pins = useCommentPins();
  const { covers } = useCanvasEdges();
  const edge = useEdge("plate");

  if (!session || !visible) return null;

  const countFor = (id: string) =>
    session.votes.find((row) => row.object_id === id)?.votes ?? 0;

  const labelFor = (widget: Widget | undefined, id: string) =>
    objectLabel(id, widget, {
      typeName,
      unnamed: (tail) => t("facilitation.vote.unnamed", { name: tail }),
    });

  const canvas = { x: 0, y: 0, ...viewport };
  /** Where a counter can be seen and pressed: not under the rail, not on the very edge. */
  const area = {
    x: railReserve,
    y: CHIP_VIEWPORT_MARGIN,
    width: viewport.width - railReserve - CHIP_VIEWPORT_MARGIN,
    height: viewport.height - 2 * CHIP_VIEWPORT_MARGIN,
  };
  const onScreen = (box: Parameters<typeof screenBox>[0]) => screenBox(box, camera, viewport);
  const labelPlates = labelWorld.map(onScreen);
  const blocked = [
    ...covers,
    ...pins.map((pin) => {
      const at = onScreen({ ...pin, width: 0, height: 0 });
      return pinBox(at);
    }),
  ];
  const caption = running ? t("facilitation.vote.chipMine") : t("facilitation.vote.total");

  return (
    <>
      <span ref={edge} data-edge="inside" className="vote-board-slot">
      <Button
        variant="secondary"
        className={`vote-board-bar${running ? "" : " ended"}`}
        onClick={onOpen}
      >
        <span className="vote-board-dot" aria-hidden="true" />
        <strong>
          {running ? t("facilitation.vote.barRunning") : t("facilitation.vote.boardEnded")}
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
            <span>
              {t("facilitation.vote.youHave", {
                left: session.remaining,
                total: session.votesPerSubject,
              })}
            </span>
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

      {session.objectIds.map((id) => {
        const object = voted.get(id);
        const box = object && onScreen(object.box);
        // An object that left the canvas has no counter to show; a half-visible one keeps it.
        if (!box || !intersects(box, canvas)) return null;
        const place = placeChip({
          object: box,
          area,
          shapes: chipShapes({ votes: countFor(id), running, touch, caption }),
          blocked,
          covered: [...labelPlates, ...object.neighbours.map(onScreen)],
        });
        if (!place) return null;
        return (
          <VoteChip
            key={id}
            id={id}
            place={place}
            votes={countFor(id)}
            mine={running && session.myObjectIds.includes(id)}
            running={running}
            remaining={session.remaining}
            busy={busy}
            label={labelFor(byId.get(id), id)}
            viewport={viewport}
            onVote={onVote}
            onWithdraw={onWithdraw}
          />
        );
      })}
    </>
  );
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
