import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Button, EmptyState } from "@remo/ui";
import { boardFromSnapshot, copyFragment, copyScope, snapshotFromUpdate } from "@remo/doc";
import { pick } from "@remo/canvas";
import { kindOf, rotatedBounds } from "@remo/model";
import { api } from "./api";
import { encodeFragment, writeClipboard } from "./clipboard";
import { canvasPaletteFromTokens } from "./canvasPalette";
import { buildPdfFromJpeg, canvasToBlob, preloadExportImages, renderScope } from "./exportRender";
import { copyRefusal } from "./commandRefusal";
import { useI18n } from "./i18n";
import { useNotices } from "./notices";
import { loadSettings } from "./settings";
import { versionHeading, versionLink } from "./version";
import { versionsApi, type VersionSummary } from "./versionsApi";
import { VersionCreateRoomDialog } from "./VersionCreateRoomDialog";
import { VersionExportDialog } from "./VersionExportDialog";
import { roomLink } from "./identity";

/**
 * A saved room state, read-only (V5/V9, ADR-333).
 *
 * The snapshot is decoded into a detached document and painted once; there is no socket
 * and no editor. Selection and ⌘C exist so a person can carry one frame into any room,
 * which is the only transfer the feature offers.
 */
export function VersionViewer({ roomId, roomSlug, versionId }: { roomId: string; roomSlug: string; versionId: string }) {
  const { t, lang, count } = useI18n();
  const { notify } = useNotices();
  const stage = useRef<HTMLDivElement | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);
  const board = useRef<ReturnType<typeof boardFromSnapshot> | null>(null);
  const widgets = useRef<ReturnType<typeof snapshotFromUpdate>["widgets"]>([]);
  const painted = useRef<{ box: { x: number; y: number; width: number; height: number } } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [version, setVersion] = useState<VersionSummary | null>(null);
  const [roomTitle, setRoomTitle] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [creating, setCreating] = useState(false);
  const [exportOpen, setExportOpen] = useState(
    () => new URLSearchParams(window.location.search).get("export") === "1",
  );
  const [exportBusy, setExportBusy] = useState<"png" | "pdf" | null>(null);
  const [exportFailed, setExportFailed] = useState(false);
  const snapshotRef = useRef<ReturnType<typeof snapshotFromUpdate> | null>(null);
  const themeRef = useRef<Record<string, unknown> | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const key = useRef("");

  useEffect(() => {
    let alive = true;
    setStatus("loading");
    void (async () => {
      try {
        const [access, meta] = await Promise.all([
          api.access(roomId),
          versionsApi.get(roomId, versionId),
        ]);
        if (!access.access.allowed) {
          if (alive) setStatus("unavailable");
          return;
        }
        const bytes = await versionsApi.state(roomId, versionId);
        if (!alive) return;
        const snapshot = snapshotFromUpdate(bytes);
        const settings = loadSettings();
        const theme = {
          fontFamily: settings.text.fontFamily,
          fontCap: settings.notes.fontCap,
          shapeStrokeWidth: settings.shapes.strokeWidth,
          cardPlaceholder: t("kanban.cardPlaceholder"),
          kanbanTitle: t("canvas.kanbanPlate"),
          timerExpired: t("facilitation.timer.timeUp"),
          stickerBackLabel: t("sticky.backSide"),
          imageUnavailable: t("canvas.imageUnavailable"),
          palette: canvasPaletteFromTokens(),
          tags: new Map(Object.values(snapshot.tags ?? {}).map((tag) => [tag.id, tag])),
          cardStatus: {
            todo: t("card.status.todo"),
            in_progress: t("card.status.in_progress"),
            done: t("card.status.done"),
          },
        };
        // Pictures are held by the version's file ids; the file route accepts them
        // because the collector and the read path both know about a version's holds.
        const images = await preloadExportImages({
          widgets: snapshot.widgets,
          kanbanStates: snapshot.kanbanStates,
          selectedIds: [],
          scope: "board",
          scale: 1.5,
        });
        const result = renderScope({
          widgets: snapshot.widgets,
          kanbanStates: snapshot.kanbanStates,
          selectedIds: [],
          scope: "board",
          settings,
          theme: theme as never,
          scale: 1.5,
          image: images.image,
          imageUnavailable: images.unavailable,
        });
        if (!result) {
          if (alive) setStatus("ready");
          return;
        }
        setRoomTitle(access.board?.title ?? "");
        setVersion(meta.version);
        widgets.current = snapshot.widgets;
        snapshotRef.current = snapshot;
        themeRef.current = theme;
        board.current = boardFromSnapshot(bytes);
        painted.current = { box: result.box };
        result.canvas.className = "version-canvas";
        result.canvas.dataset.width = String(result.width);
        result.canvas.dataset.height = String(result.height);
        wrap.current?.replaceChildren(result.canvas);
        setStatus("ready");
      } catch {
        if (alive) setStatus("unavailable");
      }
    })();
    return () => { alive = false; };
  }, [roomId, versionId, t]);

  // Zoom is presentation only: the painted canvas is one bitmap and never re-renders.
  useEffect(() => {
    const canvas = wrap.current?.querySelector("canvas");
    if (!canvas) return;
    const width = Number(canvas.dataset.width ?? canvas.width);
    canvas.style.width = `${Math.round(width * zoom)}px`;
    canvas.style.height = "auto";
  }, [zoom, status]);

  const back = useCallback(() => {
    window.location.assign(`${roomLink(roomSlug)}?lang=${lang}`);
  }, [lang, roomSlug]);

  const copySelected = useCallback(() => {
    if (!selected || !board.current) return;
    const fragment = copyFragment(board.current, [selected]);
    if (!fragment) {
      const refusal = copyRefusal({ ids: [selected], widgets: widgets.current });
      if (refusal) notify("info", { body: t(refusal) });
      return;
    }
    void writeClipboard(encodeFragment(fragment, {
      versionId,
      versionName: version?.name ?? "",
      roomTitle,
    }));
    notify("success", {
      body: t("version.copied", { objects: count("objects", fragment.widgets.length) }),
    });
    if (copyScope(board.current, [selected]).left.some((widget) => kindOf(widget.type).single)) {
      notify("info", { body: t("copy.timerSkipped") });
    }
  }, [count, notify, selected, t]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !creating) {
        if (selected) setSelected(null);
        else back();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.code === "KeyC" && selected) {
        event.preventDefault();
        copySelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [back, copySelected, creating, selected]);

  const onStageClick = (event: MouseEvent) => {
    const canvas = wrap.current?.querySelector("canvas");
    const box = painted.current?.box;
    if (!canvas || !box) return;
    const rect = canvas.getBoundingClientRect();
    const point = {
      x: box.x + (event.clientX - rect.left) / (rect.width / Math.max(1, box.width)),
      y: box.y + (event.clientY - rect.top) / (rect.height / Math.max(1, box.height)),
    };
    const hit = pick(widgets.current, point, () => false);
    setSelected(hit ? hit.id : null);
  };

  const runExport = async (format: "png" | "pdf") => {
    const snapshot = snapshotRef.current;
    const theme = themeRef.current;
    if (!snapshot) return;
    setExportBusy(format);
    setExportFailed(false);
    try {
      const job = await versionsApi.exportJob(roomId, versionId, {
        format,
        scope: "board",
        objectCount: snapshot.widgets.length,
      });
      const images = await preloadExportImages({
        widgets: snapshot.widgets,
        kanbanStates: snapshot.kanbanStates,
        selectedIds: [],
        scope: "board",
        scale: 2,
      });
      const paintedView = renderScope({
        widgets: snapshot.widgets,
        kanbanStates: snapshot.kanbanStates,
        selectedIds: [],
        scope: "board",
        settings: loadSettings(),
        theme: theme as never,
        scale: 2,
        image: images.image,
        imageUnavailable: images.unavailable,
      });
      if (!paintedView) throw new Error("EMPTY_BOARD");
      let blob: Blob;
      if (format === "png") {
        blob = await canvasToBlob(paintedView.canvas, "image/png");
      } else {
        const jpeg = await canvasToBlob(paintedView.canvas, "image/jpeg", 0.92);
        blob = buildPdfFromJpeg(
          new Uint8Array(await jpeg.arrayBuffer()),
          paintedView.width,
          paintedView.height,
        );
      }
      await api.completeExportJob(roomId, job.job.id, blob.size);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${roomTitle || "room"} — ${version?.name ?? "version"}.${format}`;
      anchor.click();
      URL.revokeObjectURL(url);
      setExportOpen(false);
    } catch {
      setExportFailed(true);
    } finally {
      setExportBusy(null);
    }
  };

  const selectedWidget = selected ? widgets.current.find((widget) => widget.id === selected) : null;
  const box = painted.current?.box;
  const overlay = selectedWidget && box
    ? (() => {
        const bounds = rotatedBounds(selectedWidget);
        const natural = wrap.current?.querySelector("canvas");
        const scale = natural ? Number(natural.dataset.width ?? natural.width) / Math.max(1, box.width) : 1;
        return {
          left: (bounds.x - box.x) * scale * zoom,
          top: (bounds.y - box.y) * scale * zoom,
          width: bounds.width * scale * zoom,
          height: bounds.height * scale * zoom,
        };
      })()
    : null;

  const copyLink = () => {
    void navigator.clipboard?.writeText(window.location.origin + versionLink(roomSlug, versionId))
      .catch(() => {});
    notify("success", { body: t("version.linkCopied") });
  };

  return (
    <div className="version-viewer">
      <header className="version-header">
        <div className="version-heading">
          <strong>{roomTitle || t("board.untitled")}</strong>
          <span className="version-caption">
            {version ? versionHeading(version.name, lang) : ""}
          </span>
        </div>
        <div className="version-actions">
          <Button variant="ghost" onClick={copyLink}>{t("version.copyLink")}</Button>
          <Button variant="ghost" onClick={() => setExportOpen(true)}>{t("version.export")}</Button>
          <Button variant="ghost" onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
            aria-label={t("version.zoomOut")}>−</Button>
          <Button variant="ghost" onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
            aria-label={t("version.zoomIn")}>+</Button>
          <Button variant="secondary" onClick={back}>{t("version.toRoom")}</Button>
          <Button variant="primary" onClick={() => setCreating(true)}>{t("version.createRoom")}</Button>
        </div>
      </header>
      <main className="version-stage" ref={stage} onClick={onStageClick}>
        {status === "loading" && <p className="version-loading">{t("version.loading")}</p>}
        {status === "unavailable" && (
          <EmptyState icon="journal" title={t("version.unavailable")}>
            {t("version.unavailableBody")}
          </EmptyState>
        )}
        <div className="version-canvas-wrap" ref={wrap}>
          {overlay && <span className="version-selection" style={overlay} aria-hidden="true" />}
        </div>
      </main>
      <VersionExportDialog
        open={exportOpen}
        busy={exportBusy}
        failed={exportFailed}
        onExport={(format) => void runExport(format)}
        onClose={() => setExportOpen(false)}
      />
      <VersionCreateRoomDialog
        open={creating}
        roomTitle={roomTitle}
        version={version}
        busy={createBusy}
        failed={createFailed}
        onClose={() => setCreating(false)}
        onConfirm={(name) => {
          setCreateBusy(true);
          setCreateFailed(false);
          if (!key.current) key.current = crypto.randomUUID();
          void versionsApi.duplicate(roomId, versionId, { name, idempotencyKey: key.current })
            .then((result) =>
              window.location.assign(
                result.board.slug
                  ? `${roomLink(result.board.slug)}?lang=${lang}`
                  : "/",
              ),
            )
            .catch(() => setCreateFailed(true))
            .finally(() => setCreateBusy(false));
        }}
      />
    </div>
  );
}
