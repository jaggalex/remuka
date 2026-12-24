import { useEffect, useMemo, useState } from "react";
import type { Widget } from "@remo/model";
import { Button, Lightbox, Spinner } from "@remo/ui";
import { useI18n } from "./i18n";
import { downloadOriginal, imageVariantUrl, originalFileUrl } from "./apiFiles";
import { attachmentFilename } from "./backupFormat";
import { currentRoom } from "./identity";
import { useBoardCapability } from "./accessSnapshot";
import { closeImageViewer, useImageViewer } from "./imageViewer";
import { useCoarsePointer } from "./useCoarsePointer";
import { usePictureView } from "./usePictureView";

/**
 * The full-window view of one picture (`spec/images.md` §9.7).
 *
 * The bytes come from the same `/files/...` address the canvas uses — `w2048`, because a
 * viewer is the one place a picture is looked at, not glanced at. Zoom and pan are local
 * view state, never the document's: looking closely at a picture does not change the room.
 * Download is offered only with `board.export`, which is also the right the original route
 * checks, so the button and the answer cannot disagree.
 */
export function ImageLightbox({ widgets }: { widgets: Widget[] }) {
  const { t, typeName } = useI18n();
  const openId = useImageViewer();
  const widget = openId ? widgets.find((candidate) => candidate.id === openId) : undefined;
  const canExport = useBoardCapability("board.export");
  const coarse = useCoarsePointer();
  const { stageRef, view, setView, handlers } = usePictureView(Boolean(openId));
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const image = widget?.type === "image" ? widget : undefined;
  const fileId = image?.fileId;
  const boardId = currentRoom();
  const metadataUrl = image && !image.name && !failed && fileId && canExport
    ? originalFileUrl(fileId, boardId)
    : null;
  const [original, setOriginal] = useState<{ url: string; name: string } | null>(null);
  const naturalWidth = image?.naturalWidth ?? 0;
  const naturalHeight = image?.naturalHeight ?? 0;

  useEffect(() => {
    setOriginal(null);
    if (!metadataUrl) return;
    const controller = new AbortController();
    async function loadName(url: string) {
      try {
        const response = await fetch(url, { method: "HEAD", cache: "no-store", signal: controller.signal });
        const name = response.ok && attachmentFilename(response.headers.get("Content-Disposition") ?? "");
        if (name && !controller.signal.aborted) setOriginal({ url, name });
      } catch {
        // Offline, revoked or closed: the ordinary object title remains available.
      }
    }
    void loadName(metadataUrl);
    return () => controller.abort();
  }, [metadataUrl, openId]);

  // A different picture starts fitted, not at whatever the previous one was zoomed to.
  useEffect(() => {
    if (!openId) return;
    setView({ scale: 1, x: 0, y: 0 });
    setLoaded(false);
    setFailed(false);
  }, [openId, fileId, setView]);

  // The object may disappear while the viewer is open (deleted elsewhere or by undo).
  useEffect(() => {
    if (openId && widgets.some((candidate) => candidate.id === openId)) return;
    if (openId) closeImageViewer();
  }, [openId, widgets]);

  const url = useMemo(
    () => (fileId ? imageVariantUrl(fileId, "w2048", boardId) : ""),
    [fileId, boardId],
  );

  if (!openId) return null;
  if (!image) {
    // The object was deleted (or the link is stale): the viewer has nothing to show.
    return null;
  }

  const fitScale = () => {
    const box = stageRef.current?.getBoundingClientRect();
    if (!box || !naturalWidth || !naturalHeight) return 1;
    return Math.min(box.width / naturalWidth, box.height / naturalHeight, 1);
  };

  const toggleFit = () => {
    const fit = fitScale();
    // Not fitted — fit it. Fitted — 100 %: one picture pixel per screen pixel. A small
    // picture zooms in, a large one overflows and is panned by dragging.
    setView({ scale: view.scale === fit ? 1 : fit, x: 0, y: 0 });
  };

  const filename = original && original.url === metadataUrl ? original.name : null;
  return (
    <Lightbox
      title={image.name || filename || image.alt || typeName("image")}
      subtitle={
        naturalWidth && naturalHeight
          ? `${naturalWidth} × ${naturalHeight}`
          : undefined
      }
      caption={image.alt ? t("image.lightbox.caption", { text: image.alt }) : undefined}
      hint={failed ? undefined : t(coarse ? "image.lightbox.hintTouch" : "image.lightbox.hint")}
      onClose={closeImageViewer}
      actions={
        canExport && fileId ? (
          <Button
            variant="ghost"
            size="compact"
            className="image-lightbox-download"
            onClick={() => downloadOriginal(fileId, boardId)}
          >
            {t("image.lightbox.download")}
          </Button>
        ) : undefined
      }
    >
      <div
        ref={stageRef}
        className="image-lightbox-stage"
        onDoubleClick={toggleFit}
        {...handlers}
      >
        {!loaded && !failed && (
          <span className="image-lightbox-loading">
            <Spinner />
          </span>
        )}
        {failed ? (
          <p className="image-lightbox-missing">{t("canvas.imageUnavailable")}</p>
        ) : (
          <img
            className="image-lightbox-picture"
            src={url}
            alt={image.alt || t("image.noDescription")}
            draggable={false}
            style={{
              width: naturalWidth ? naturalWidth * view.scale : undefined,
              height: naturalHeight ? naturalHeight * view.scale : undefined,
              transform: `translate(${view.x}px, ${view.y}px)`,
            }}
            onLoad={() => {
              setLoaded(true);
              // Open fitted: a 6000 px photo at 100 % would start cropped in every
              // direction, which reads as a bug rather than as a zoom level.
              setView((now) => ({ ...now, scale: fitScale() }));
            }}
            onError={() => setFailed(true)}
          />
        )}
      </div>
    </Lightbox>
  );
}
