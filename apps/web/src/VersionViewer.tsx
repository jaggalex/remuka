import { useEffect, useRef, useState } from "react";
import { Button, EmptyState } from "@remo/ui";
import { snapshotFromUpdate } from "@remo/doc";
import { api } from "./api";
import { canvasPaletteFromTokens } from "./canvasPalette";
import { renderScope } from "./exportRender";
import { useI18n } from "./i18n";
import { loadSettings } from "./settings";
import { versionHeading, versionLink } from "./version";
import { versionsApi, type VersionSummary } from "./versionsApi";
import { VersionCreateRoomDialog } from "./VersionCreateRoomDialog";

/**
 * A saved room state, read-only (V5/V9, ADR-333).
 *
 * The snapshot is decoded into a detached document and painted once. There is no socket,
 * no tool rail and no editor: the screen cannot write into the live room at all.
 */
export function VersionViewer({ roomId, versionId }: { roomId: string; versionId: string }) {
  const { t, lang } = useI18n();
  const stage = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [version, setVersion] = useState<VersionSummary | null>(null);
  const [roomTitle, setRoomTitle] = useState("");
  const [creating, setCreating] = useState(false);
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
        setRoomTitle(access.board?.title ?? "");
        setVersion(meta.version);
        setStatus("ready");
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
        const painted = renderScope({
          widgets: snapshot.widgets,
          kanbanStates: snapshot.kanbanStates,
          selectedIds: [],
          scope: "board",
          settings,
          theme: theme as never,
          scale: 1.5,
        });
        const host = stage.current;
        if (host && painted) {
          painted.canvas.className = "version-canvas";
          host.replaceChildren(painted.canvas);
        }
      } catch {
        if (alive) setStatus("unavailable");
      }
    })();
    return () => { alive = false; };
  }, [roomId, versionId, t]);

  const back = () => window.location.assign(`/?room=${encodeURIComponent(roomId)}`);
  const copyLink = () => {
    void navigator.clipboard?.writeText(window.location.origin + versionLink(roomId, versionId))
      .catch(() => {});
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !creating) back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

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
          <Button variant="secondary" onClick={back}>{t("version.toRoom")}</Button>
          <Button variant="primary" onClick={() => setCreating(true)}>{t("version.createRoom")}</Button>
        </div>
      </header>
      <main className="version-stage" ref={stage}>
        {status === "loading" && <p className="version-loading">{t("version.loading")}</p>}
        {status === "unavailable" && (
          <EmptyState icon="journal" title={t("version.unavailable")}>
            {t("version.unavailableBody")}
          </EmptyState>
        )}
      </main>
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
            .then((result) => window.location.assign(`/?room=${encodeURIComponent(result.board.id)}`))
            .catch(() => setCreateFailed(true))
            .finally(() => setCreateBusy(false));
        }}
      />
    </div>
  );
}
