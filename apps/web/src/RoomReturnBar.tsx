import { useEffect, useState } from "react";
import { Button, Link } from "@remo/ui";
import { api } from "./api";
import { ExternalAgentDialog } from "./ExternalAgentDialog";
import { useI18n } from "./i18n";
import { organisationHref } from "./organisationRoute";
import { roomOfTab, roomReturnHref } from "./roomReturn";

/**
 * The agent settings opened from a room (ADR-375): the way back to that room and, beside
 * it, the access of an external agent, which belongs to the room and not to this page.
 */
export function RoomReturnBar({ orgSlug }: { orgSlug: string | null }) {
  const { t } = useI18n();
  const [slug] = useState(roomOfTab);
  const [room, setRoom] = useState<{ id: string; title: string; manages: boolean } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    void (async () => {
      const { room: found } = await api.resolveRoom(slug);
      const { access } = await api.access(found.id);
      if (live) setRoom({
        id: found.id,
        title: found.title || t("board.untitled"),
        manages: access.capabilities.includes("board.manage") || Boolean(access.canRevokeExternalAgentGrants),
      });
    })().catch(() => {
      // The link alone stays: the room explains itself when it is opened.
    });
    return () => { live = false; };
  }, [slug, t]);

  if (!slug) return null;
  return (
    <div className="org-room-return">
      <Link href={roomReturnHref(slug)}>← {t("help.back")}</Link>
      {room && (
        <div className="org-room-agent">
          <div>
            <strong>{t("externalAgent.title")}</strong>
            <p>{t(room.manages ? "externalAgent.roomScope" : "externalAgent.roomManagers", { room: room.title })}</p>
          </div>
          {room.manages && <Button size="compact" onClick={() => setOpen(true)}>{t("roomSettings.issue")}</Button>}
        </div>
      )}
      {open && room && (
        <ExternalAgentDialog boardId={room.id} onClose={() => setOpen(false)}
          onSeePlans={() => window.location.assign(organisationHref("billing", orgSlug))} />
      )}
    </div>
  );
}
