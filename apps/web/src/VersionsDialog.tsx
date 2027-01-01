import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Menu,
  Spinner,
  type MenuItem,
} from "@remo/ui";
import { HelpLink } from "./help/HelpLink";
import { useI18n } from "./i18n";
import { useMenuFocus } from "./useMenuFocus";
import { defaultVersionName, formatVersionStamp } from "./version";
import type { VersionList, VersionSummary } from "./versionsApi";

const loadingStyle: CSSProperties = {
  display: "grid",
  placeItems: "center",
  padding: "var(--space-8)",
};
const rowTitleStyle: CSSProperties = {
  font: "var(--type-body)",
  fontWeight: 600,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const rowMetaStyle: CSSProperties = {
  font: "var(--type-caption)",
  color: "var(--text-secondary)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

/**
 * One row's `⋯`: Open, Export, Copy link, Create a room, Delete.
 *
 * Delete is offered only to the version's author, and only while the account id is known:
 * the delivery has no owner overriding another person's snapshot (ADR-333).
 */
function VersionRowMenu({
  version,
  canCreateRoom,
  canDelete,
  onOpen,
  onExport,
  onCopyLink,
  onCreateRoom,
  onDelete,
}: {
  version: VersionSummary;
  canCreateRoom: boolean;
  canDelete: boolean;
  onOpen: (version: VersionSummary) => void;
  onExport: (version: VersionSummary) => void;
  onCopyLink: (version: VersionSummary) => void;
  onCreateRoom: (version: VersionSummary) => void;
  onDelete: (version: VersionSummary) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useMenuFocus(open, true);
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  const items: MenuItem[] = [
    { label: t("version.open"), icon: "eye", onSelect: run(() => onOpen(version)) },
    { label: t("version.export"), icon: "download", onSelect: run(() => onExport(version)) },
    { label: t("version.copyLink"), icon: "link", onSelect: run(() => onCopyLink(version)) },
  ];
  if (canCreateRoom) {
    items.push({
      label: t("version.createRoom"),
      icon: "duplicate",
      onSelect: run(() => onCreateRoom(version)),
    });
  }
  if (canDelete) {
    items.push(
      { separator: true },
      { label: t("version.delete"), icon: "trash", danger: true, onSelect: run(() => onDelete(version)) },
    );
  }

  return (
    <span
      className="selection-more"
      ref={anchor}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <IconButton
        icon="more"
        label={t("inspector.moreActions")}
        size="compact"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      />
      {open && (
        <Menu
          label={t("inspector.moreActions")}
          items={items}
          onClose={() => setOpen(false)}
        />
      )}
    </span>
  );
}

/**
 * «Версии комнаты» (ADR-333): the saved snapshots of this room.
 *
 * The dialog only reads and asks: it never fetches. The parent owns the list, the save
 * call and the navigation, so the same component serves the menu entry and the room
 * settings. A version is immutable, so there is no rename or edit here — only open,
 * export, copy, create a room from it, and the author's delete.
 */
export function VersionsDialog({
  open,
  boardTitle,
  list,
  loading,
  error,
  canCreateRoom,
  currentUserId,
  onRetry,
  onSave,
  onOpen,
  onExport,
  onCopyLink,
  onCreateRoom,
  onDelete,
  onOpenSettings,
  onClose,
}: {
  open: boolean;
  boardTitle: string;
  list: VersionList | null;
  loading: boolean;
  error: boolean;
  canCreateRoom: boolean;
  currentUserId: string | null;
  onRetry: () => void;
  onSave: (name: string) => Promise<void> | void;
  onOpen: (version: VersionSummary) => void;
  onExport: (version: VersionSummary) => void;
  onCopyLink: (version: VersionSummary) => void;
  onCreateRoom: (version: VersionSummary) => void;
  onDelete: (version: VersionSummary) => Promise<void> | void;
  /** Only for whoever may turn versions on (ADR-375). */
  onOpenSettings?: () => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VersionSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const nameField = useRef<HTMLDivElement>(null);

  // The default is a moment, so it is computed when the field opens and selected at once:
  // the person can type over it without clearing it (V4, ADR-333).
  useEffect(() => {
    if (!saveOpen) return;
    const input = nameField.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [saveOpen]);

  // The dialog is mounted while closed, so a nested confirmation must not survive the
  // parent closing the whole surface and opening it again on another room.
  useEffect(() => {
    if (open) return;
    setSaveOpen(false);
    setDeleteTarget(null);
  }, [open]);

  if (!open) return null;

  const canSave = Boolean(list?.enabled && list.canSave);
  const canCreate = canCreateRoom && Boolean(list?.canCreateRoom);
  const versions = list?.versions ?? [];
  const heading =
    lang === "ru"
      ? `${t("version.dialogTitle")} «${boardTitle}»`
      : `${t("version.dialogTitle")} “${boardTitle}”`;

  const openSave = () => {
    setSaveName(defaultVersionName(new Date(), lang));
    setSaveOpen(true);
  };

  const submitSave = async () => {
    const name = saveName.trim();
    if (!name || saving) return;
    setSaving(true);
    try {
      await onSave(name);
      setSaveOpen(false);
    } catch {
      // The parent reports the refusal; the name stays in the field for a retry.
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await onDelete(deleteTarget);
      setDeleteTarget(null);
    } catch {
      // Same contract as save: the parent owns the message, the dialog stays for a retry.
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dialog
        title={heading}
        description={t("version.description")}
        size="md"
        help={<HelpLink topicId="room.versions" />}
        onClose={onClose}
        footer={
          canSave ? (
            <Button variant="primary" icon="plus" onClick={openSave}>
              {t("version.save")}
            </Button>
          ) : undefined
        }
      >
        {list && !list.enabled && !loading && !error && (
          <div className="version-off"><Banner tone="info" title={t("version.offTitle")}
            action={onOpenSettings && { label: t("roomSettings.menu"), onClick: onOpenSettings }}>
            {t(onOpenSettings ? "version.offBody" : "version.offManagers")}
          </Banner></div>
        )}

        {loading && (
          <div style={loadingStyle}>
            <Spinner />
          </div>
        )}

        {!loading && error && (
          <Banner
            tone="danger"
            title={t("version.error")}
            action={{ label: t("version.retry"), onClick: onRetry }}
          >
            {t("version.errorBody")}
          </Banner>
        )}

        {!loading && !error && list && (
          <>
            {list.enabled && !list.canSave && <p className="muted">{t("version.readOnlyHint")}</p>}
            {versions.length === 0 ? (
              <EmptyState icon="archive" title={t("version.emptyTitle")}>
                {t("version.emptyBody")}
              </EmptyState>
            ) : (
              <ul className="rm-list">
                {versions.map((version) => {
                  const meta = `${formatVersionStamp(version.createdAt, lang)} · ${version.authorName}`;
                  return (
                    <li key={version.id} className="rm-list-item">
                      <div className="rm-list-main">
                        <div style={rowTitleStyle} title={version.name}>
                          {version.name}
                        </div>
                        <div style={rowMetaStyle} title={version.authorName}>
                          {meta}
                        </div>
                      </div>
                      <VersionRowMenu
                        version={version}
                        canCreateRoom={canCreate}
                        canDelete={Boolean(currentUserId && version.authorId === currentUserId)}
                        onOpen={onOpen}
                        onExport={onExport}
                        onCopyLink={onCopyLink}
                        onCreateRoom={onCreateRoom}
                        onDelete={setDeleteTarget}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </Dialog>

      {saveOpen && (
        <Dialog
          size="sm"
          title={t("version.saveTitle")}
          dismissable={!saving}
          onClose={() => setSaveOpen(false)}
          footer={
            <>
              <Button variant="secondary" disabled={saving} onClick={() => setSaveOpen(false)}>
                {t("version.cancel")}
              </Button>
              <Button
                variant="primary"
                loading={saving}
                disabled={!saveName.trim()}
                onClick={() => void submitSave()}
              >
                {t("version.saveSubmit")}
              </Button>
            </>
          }
        >
          <div ref={nameField}>
            <Input
              label={t("version.name")}
              hint={t("version.saveHint")}
              value={saveName}
              onChange={(event) => setSaveName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submitSave();
              }}
            />
          </div>
        </Dialog>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={t("version.deleteTitle")}
          confirmLabel={t("version.deleteSubmit")}
          loading={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        >
          <p>{t("version.deleteBody", { name: deleteTarget.name })}</p>
          <p className="muted">{t("version.deleteKeep")}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
