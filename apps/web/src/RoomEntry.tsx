import { useCallback, useEffect, useState } from "react";
import { Banner, Button } from "@remo/ui";
import { api, ApiError } from "./api";
import { AuthDialog } from "./AuthDialog";
import { BoardApp } from "./BoardApp";
import { LinkPasswordGate } from "./LinkPasswordGate";
import { RoomGateCard } from "./RoomGateCard";
import { VersionViewer } from "./VersionViewer";
import { setResolvedRoom } from "./identity";
import { useI18n } from "./i18n";
import { rememberRoomForTab } from "./roomReturn";

/**
 * The one room entry (ADR-336).
 *
 * The browser address is `/r/<slug>`; the app needs the immutable board id for the API
 * and the socket. This screen resolves the address through the public entry, which
 * returns the id only after the room's access decision. The gates therefore run here,
 * keyed by the address, before `BoardApp` (and its socket) ever mounts.
 */
type Entry =
  | { kind: "loading" }
  | { kind: "ready"; id: string; slug: string }
  | { kind: "gate"; code: string }
  /** The server is restarting, offline or behind a broken proxy; the address may be fine. */
  | { kind: "unreachable" };

export function RoomEntry({ slug, versionId }: { slug: string; versionId: string | null }) {
  const { t } = useI18n();
  const [entry, setEntry] = useState<Entry>({ kind: "loading" });
  const [authOpen, setAuthOpen] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const resolve = useCallback(async () => {
    setEntry({ kind: "loading" });
    try {
      const { room } = await api.resolveRoom(slug);
      setResolvedRoom({ id: room.id, slug: room.slug, title: room.title });
      rememberRoomForTab(room.slug);
      setEntry({ kind: "ready", id: room.id, slug: room.slug });
    } catch (failure) {
      // A 4xx is a decision. A network failure, a 5xx or an HTML error page is not: the
      // room is not gone, and closing the gate on a restarting server is the bug this
      // state exists to avoid (the same rule as `useBoardAccess`).
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        setEntry({ kind: "gate", code: failure.code || "ROOM_NOT_FOUND" });
      } else {
        setEntry({ kind: "unreachable" });
      }
    }
  }, [slug]);

  useEffect(() => {
    void resolve();
  }, [resolve]);

  // One quiet retry, then the person can ask again. No timer outlives the screen.
  useEffect(() => {
    if (entry.kind !== "unreachable") return;
    const timer = window.setTimeout(() => void resolve(), 3_000);
    return () => window.clearTimeout(timer);
  }, [entry.kind, resolve]);

  async function claim() {
    setClaimError(null);
    try {
      await api.claimRoom(slug);
      await resolve();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : "";
      if (code === "AUTH_REQUIRED") {
        setAuthOpen(true);
        return;
      }
      if (code === "ALREADY_CLAIMED") {
        await resolve();
        return;
      }
      setClaimError(
        code === "ORG_REQUIRED" || code === "TEAM_REQUIRED"
          ? t("roomEntry.claimNoOrg")
          : code === "CLAIM_REJECTED"
            ? t("roomEntry.claimRejected")
            : t("roomEntry.claimFailed"),
      );
    }
  }

  if (entry.kind === "ready") {
    return versionId ? (
      <VersionViewer roomId={entry.id} roomSlug={entry.slug} versionId={versionId} />
    ) : (
      <BoardApp onLinkInactive={() => setEntry({ kind: "gate", code: "LINK_INACTIVE" })} />
    );
  }

  if (entry.kind === "loading") {
    return (
      <RoomGateCard title={t("roomEntry.opening")} description={t("roomEntry.openingHint")}>
        <span aria-hidden="true" />
      </RoomGateCard>
    );
  }

  if (entry.kind === "unreachable") {
    return (
      <RoomGateCard
        title={t("roomEntry.unreachable")}
        description={t("roomEntry.unreachableHint")}
      >
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          <Button variant="primary" onClick={() => void resolve()}>
            {t("roomEntry.retry")}
          </Button>
          <Button variant="ghost" onClick={() => window.location.assign("/")}>
            {t("iam.gateHome")}
          </Button>
        </div>
      </RoomGateCard>
    );
  }

  if (entry.code === "PASSWORD_REQUIRED") {
    return (
      <LinkPasswordGate
        unlock={(password) => api.unlockRoom(slug, password)}
        onUnlocked={() => void resolve()}
      />
    );
  }

  if (entry.code === "AUTH_REQUIRED") {
    return (
      <>
        <RoomGateCard title={t("iam.gateSignIn")} description={t("iam.signInToOpen")}>
          <Button variant="primary" onClick={() => setAuthOpen(true)}>
            {t("auth.login")}
          </Button>
        </RoomGateCard>
        <AuthDialog
          open={authOpen}
          onClose={() => setAuthOpen(false)}
          onSignedIn={() => {
            setAuthOpen(false);
            void resolve();
          }}
        />
      </>
    );
  }

  if (entry.code === "UNCLAIMED") {
    return (
      <>
        <RoomGateCard title={t("iam.gateUnclaimed")} description={t("iam.unclaimed")}>
          {claimError && <Banner tone="danger">{claimError}</Banner>}
          <Button variant="primary" onClick={() => void claim()}>
            {t("iam.claim")}
          </Button>
        </RoomGateCard>
        <AuthDialog
          open={authOpen}
          onClose={() => setAuthOpen(false)}
          onSignedIn={() => {
            setAuthOpen(false);
            void claim();
          }}
        />
      </>
    );
  }

  if (entry.code === "ORG_SUSPENDED") {
    return (
      <RoomGateCard
        title={t("roomEntry.suspended")}
        description={t("roomEntry.suspendedHint")}
      >
        <Button variant="primary" onClick={() => window.location.assign("/")}>
          {t("iam.gateHome")}
        </Button>
      </RoomGateCard>
    );
  }

  // An unknown address and a disabled or expired link look the same to a visitor: no
  // title, one way home (ADR-069, ADR-336).
  return (
    <RoomGateCard title={t("iam.gateInactive")} description={t("iam.linkInactive")}>
      <Button variant="primary" onClick={() => window.location.assign("/")}>
        {t("iam.gateHome")}
      </Button>
    </RoomGateCard>
  );
}
