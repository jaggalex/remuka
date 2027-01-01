import { useMemo } from "react";
import type { Camera, KanbanLayout } from "@remo/canvas";
import type { Widget } from "@remo/model";
import type { VoteSession } from "./api";
import { placementOfCard } from "./canvasGeometry";
import { useI18n } from "./i18n";
import { useNow } from "./useNow";
import {
  CHIP_VIEWPORT_MARGIN,
  chipShapes,
  connectorLabelBoxes,
  intersects,
  pinBox,
  placeChips,
  screenBox,
  votedObjects,
} from "./vote/chipPlacement";
import { useCommentPins } from "./commentPins";
import { useCanvasEdges } from "./edges/canvasEdges";
import { useCoarsePointer } from "./useCoarsePointer";
import { VoteBar } from "./vote/VoteBar";
import { VoteChip } from "./vote/VoteChip";
import { objectLabel } from "./vote/voteLabels";
import { sameDeadline, voteBudget } from "./vote/voteModel";
import { reachOf } from "./vote/voteReach";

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
  wasDeleted,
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
  wasDeleted: (id: string) => boolean;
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

  if (!session || !visible) return null;

  const budget = voteBudget(session, wasDeleted);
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
  const blocked = [
    ...covers,
    ...pins.map((pin) => {
      const at = onScreen({ ...pin, width: 0, height: 0 });
      return pinBox(at);
    }),
  ];
  const caption = running ? t("facilitation.vote.chipMine") : t("facilitation.vote.total");
  const places = placeChips({
    voted, area, blocked, onScreen, canvas,
    labels: labelWorld.map(onScreen),
    shapesOf: (id) => chipShapes({ votes: countFor(id), running, touch, caption }),
  });
  const seen = [...voted.values()].some(({ box }) => intersects(onScreen(box), area));
  // Coming closer gives nothing to a person without votes left.
  const reach = running && budget.left > 0 ? reachOf(places.values(), seen) : "plus";

  return (
    <>
      <VoteBar
        session={session}
        budget={budget}
        running={running}
        left={left}
        pinnedToTimer={pinnedToTimer}
        meId={meId}
        reach={reach}
        onOpen={onOpen}
      />

      {session.objectIds.map((id) => {
        const place = places.get(id);
        if (!place) return null;
        return (
          <VoteChip
            key={id}
            id={id}
            place={place}
            votes={countFor(id)}
            mine={running && session.myObjectIds.includes(id)}
            running={running}
            remaining={budget.left}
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
