import { writeClipboard } from "../clipboard";
import { useContext, useEffect, useRef, useState } from "react";
import type { Camera } from "@remo/canvas";
import { presentationSteps, type BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { Button } from "@remo/ui";
import { currentSlug, roomLink } from "../identity";
import { useI18n } from "../i18n";
import type { Tour, TourTarget } from "../tourTypes";
import { TourAccess } from "./TourAccess";
import { selectionTarget, viewportTarget, type Viewport } from "./geometry";
import { TourEditor } from "./TourEditor";
import { TourPlayer } from "./TourPlayer";

export interface PlayingTour {
  tour: Tour;
  startId?: string;
  startOffsetMs?: number;
  startPaused?: boolean;
}

async function copyStepLink(tour: Tour, stepId: string) {
  const slug = currentSlug();
  if (!slug || !tour.revision) throw new Error("Missing saved room or route");
  const url = new URL(roomLink(slug), location.origin);
  url.searchParams.set("tour", tour.tourId);
  url.searchParams.set("step", stepId);
  if (!(await writeClipboard(url.href))) throw new Error("Clipboard unavailable");
}

interface Props {
  board: BoardDocument;
  onVisibility: (hidden: ReadonlySet<string> | null) => void;
  widgets: Widget[];
  camera: Camera;
  setCamera: (camera: Camera) => void;
  viewport: Viewport;
  selectedIds: readonly string[];
  editing: boolean;
  visible: boolean;
  closeEditor: () => void;
  playing: PlayingTour | null;
  play: (value: PlayingTour | null) => void;
}

export function TourLayer({
  board,
  onVisibility,
  widgets,
  camera,
  setCamera,
  viewport,
  selectedIds,
  editing,
  visible,
  closeEditor,
  playing,
  play,
}: Props) {
  const access = useContext(TourAccess)!;
  const { t } = useI18n();
  const [link, setLink] = useState(() => new URLSearchParams(location.search).get("tour"));
  const [missing, setMissing] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const { ready, status, tours, reload } = access;
  useEffect(() => {
    if (!link || !ready || status !== "ready") return;
    const tour = tours.find((item) => item.tourId === link);
    const params = new URLSearchParams(location.search);
    const startId = params.get("step") ?? undefined;
    const at = Number(params.get("atMs") ?? NaN);
    const startOffsetMs = tour?.schema === 2 && startId && Number.isInteger(at) && at >= 0 &&
      at < (tour.byId[startId]?.durationMs ?? 0) ? at : undefined;
    if (tour && tour.order.length && (!startId || tour.order.includes(startId))) play({ tour, startId, startOffsetMs });
    else setMissing(true);
    setLink(null);
  }, [link, ready, status, tours, play]);

  const pending = Boolean(link || (editing && visible)) && status !== "ready" && !tours.length;
  if (missing || pending) {
    const loading = !missing && status === "loading";
    return (
      <div className="canvas-notice" role="status">
        {t(missing ? "tour.missingLink" : loading ? "tour.loading" : "tour.loadFailed")}
        {!missing && !loading && (
          <Button size="compact" onClick={() => void reload().catch(() => {})}>
            {t("tour.retry")}
          </Button>
        )}
        <Button
          size="compact"
          onClick={() => {
            setMissing(false);
            setLink(null);
            closeEditor();
          }}
        >
          {t("tour.dismiss")}
        </Button>
      </div>
    );
  }
  if (!editing && !playing) return null;
  return (
    <>
      {editing && (
        <div hidden={!visible || Boolean(playing)}>
          <TourEditor camera={camera} viewport={viewport} visible={visible && !playing}
            board={board}
            widgets={widgets}
            selectedIds={selectedIds}
            tours={tours}
            canEdit={access.canEdit}
            selection={selectionTarget(board, selectedIds)}
            viewportTarget={viewportTarget(camera, viewport)}
            deckTargets={presentationSteps(board).map(
              (step): TourTarget =>
                step.cell
                  ? { kind: "cell", frameId: step.frameId, ...step.cell }
                  : { kind: "widget", widgetId: step.slideId },
            )}
            onSave={access.save}
            onDelete={access.remove}
            onReload={reload}
            onLink={copyStepLink}
            onPlay={(tour, startId, startOffsetMs?: number, autoplay?: boolean) => {
              previousFocus.current = document.activeElement as HTMLElement;
              play({ tour, startId, startOffsetMs, startPaused: autoplay ? false : undefined });
            }}
            onClose={closeEditor}
          />
        </div>
      )}
      {playing && (
        <TourPlayer
          {...playing}
          onVisibility={onVisibility}
          board={board}
          widgets={widgets}
          camera={camera}
          viewport={viewport}
          setCamera={setCamera}
          onClose={() => {
            play(null);
            requestAnimationFrame(() => previousFocus.current?.focus());
          }}
        />
      )}
    </>
  );
}
