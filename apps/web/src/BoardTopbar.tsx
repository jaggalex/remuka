import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { Presence, SaveState } from "@remo/doc";
import { BrandMark, Button, ConfirmDialog, Icon, Menu, Popover, Tooltip } from "@remo/ui";
import type { SessionUser } from "./api";
import type { FollowState } from "./follow";
import { formatRemaining, TEMPLATE_KEYS, type TemplateKey } from "@remo/model";
import { useI18n } from "./i18n";
import { useChromeQuiet } from "./quietChrome";
import { roomLink, type Identity } from "./identity";
import type { Theme } from "./useTheme";
import { useMediaQuery } from "./useMediaQuery";
import { TEMPLATE_LABEL_KEY } from "./templateLabels";
import { CHROME_COMMANDS, menuCommands, reactionCommands, type ChromeCommand, type ChromeContext } from "./commands";
import { recordChromeUse } from "./chromeUse";
import { useChromeSurfaceRegistration } from "./chromeSurfaces";
import { openCommandSearch } from "./commandSearchStore";
import { RoomAppearance } from "./RoomAppearance";
import { ExternalAgentDialog } from "./ExternalAgentDialog";
import { RoomSettingsDialog } from "./RoomSettingsDialog";
import { VersionsDialog } from "./VersionsDialog";
import { VersionCreateRoomDialog } from "./VersionCreateRoomDialog";
import { useNotices } from "./notices";
import { versionLink } from "./version";
import { versionsApi, type VersionList, type VersionSummary } from "./versionsApi";
import { BoardTitleMenu } from "./topbar/BoardTitleMenu";
import { AccountMenu } from "./topbar/AccountMenu";
import { PeopleMenu } from "./topbar/PeopleMenu";
import { SaveLine } from "./topbar/SaveLine";
import { menuItemsFrom, roomMenuRows } from "./topbar/registryItems";
import { useMenuFocus } from "./useMenuFocus";
import { useHeaderMenu } from "./topbar/useHeaderMenu";
import { SessionsDialog } from "./SessionsDialog";
import { REACTIONS } from "./reactions";
import { requestPresentStart } from "./deck/presentStart";

const inviteCommand = CHROME_COMMANDS.find(command => command.id === "invite.open")!;

/** Which top-bar surface is open. One at a time: they share the same screen edge. */
type MenuView = "board" | "people" | "run" | "agent" | "templates" | "account" | null;

/**
 * The room's header: eight things, not sixteen (ADR-266 §2).
 *
 * Logo and account open the account menu; the room's name opens its own menu; faces
 * open the people list; Run, Agent, Invite and Account are the rest. The
 * timer and vote chips are states, not items: they exist only while a session runs
 * and open "Run" at their section. Every menu row comes from the chrome registry
 * (`commands.ts`), so a control that is not in the registry cannot be here.
 */
export interface BoardTopbarProps {
  anonymousLink?: boolean;
  title: string;
  titleDraft: string | null;
  setTitleDraft: (value: string | null) => void;
  titleCancelled: MutableRefObject<boolean>;
  renameBoard: (value: string) => void;
  /** "Organisation /" before the title; a personal board has no path. */
  orgName: string | null;
  boardId: string;
  /** The public address for links; from the access answer (ADR-336). */
  boardSlug: string | null;
  /** My effective role in this room, for the people list. */
  role: string | null;
  writeBlocked: boolean;
  readOnly: boolean;
  canComment: boolean;
  planFrozen: boolean;
  onOpenBilling: () => void;
  onOpenHome: () => void;
  homeHref: string;
  teamHref: string;
  teamName?: string;
  boardIcon: string;
  onAppearanceSaved: () => void;
  canShare: boolean;
  copied: boolean;
  copyShareLink: () => void;
  setShareOpen: (value: boolean) => void;
  canExport: boolean;
  canExportPdf: boolean;
  canBackup: boolean;
  canImport: boolean;
  canDuplicate: boolean;
  canConnectExternalAgent: boolean;
  /** Owner or co-owner: room-level settings and «Создать комнату из версии». */
  canManage: boolean;
  /** The saved version this room was created from, shown under its name. */
  versionOrigin?: { versionName: string; savedAt: string } | null;
  canDelete: boolean;
  canFacilitate: boolean;
  /** The number of slides in the deck: the run row starts or explains. */
  slideCount: number;
  canAskAgents: boolean;
  canUseApps: boolean;
  setSettingsOpen: (value: boolean) => void;
  setExportOpen: (value: boolean) => void;
  onRestore: () => void;
  onDuplicate: () => void;
  onTrash: () => void;
  onReplace: () => void;
  voteRunning: boolean;
  voteHint: string;
  /** Votes cast so far in the open session; zero keeps the number out of the chip. */
  voteTotal: number;
  timerRunning: boolean;
  timerHint: string;
  timerLeft: number;
  setVoteOpen: (value: boolean) => void;
  setTimerOpen: (value: boolean) => void;
  setFollowOpen: (value: boolean) => void;
  setAgentOpen: (value: boolean) => void;
  roomAgent: { name: string; enabled: boolean; status: string | null } | null;
  canAssignAgent: boolean;
  hasRoomAgentHistory: boolean;
  onOpenRoomAgent: () => void;
  onOpenAgentSettings: () => void;
  setAppsOpen: (value: boolean) => void;
  onReact: (emoji: string) => void;
  follow: FollowState;
  toggleFollow: (target: string, label: string) => void;
  myFollowers: number;
  otherPeers: number;
  visiblePresence: Presence[];
  me: SessionUser | null;
  identity: Identity;
  roleLine: string | null;
  renameSelf: (value: string) => void;
  theme: Theme;
  setTheme: (value: Theme) => void;
  /** "Calm animations" is an account preference, like the theme (ADR-266 §8). */
  calm: boolean;
  setCalm: (value: boolean) => void;
  setAccountOpen: (value: boolean) => void;
  setAuthOpen: (value: boolean) => void;
  onSignOut: () => void;
  saveState: SaveState;
  toggleInspector: () => void;
  setPresentOpen: (value: boolean) => void;
  commentsOpen: boolean;
  setCommentsOpen: (value: boolean) => void;
  commentsUnread: number;
  addTemplate: (key: TemplateKey) => void;
  /** A counter from the empty room's example link: open the template picker. */
  templateRequest: number;
}

export function BoardTopbar(props: BoardTopbarProps) {
  const { t, count, lang, setLang } = useI18n();
  const quiet = useChromeQuiet();
  const narrow = useMediaQuery("(max-width: 899px)");
  const [menu, setMenu] = useState<MenuView>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [externalAgentRoom, setExternalAgentRoom] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [versionList, setVersionList] = useState<VersionList | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState(false);
  const [createRoomFor, setCreateRoomFor] = useState<VersionSummary | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const createKey = useRef("");
  const { notify } = useNotices();
  // Opening a menu moves focus inside it, so Escape and the arrow keys work; closing
  // returns focus to the trigger (ADR-124).
  const runAnchor = useMenuFocus(menu, "run");
  const agentAnchor = useMenuFocus(menu, "agent");
  const templateAnchor = useMenuFocus(menu, "templates", ".topbar-templates-anchor .rm-popover button");
  const {
    title, titleDraft, setTitleDraft, titleCancelled, renameBoard, orgName, boardId, role,
    writeBlocked, readOnly, planFrozen, onOpenBilling, onOpenHome, canShare, copied,
    copyShareLink, setShareOpen, canExport, canBackup, canImport, canDuplicate, canDelete,
    boardSlug,
    canFacilitate, slideCount, canAskAgents, canUseApps, setSettingsOpen, setExportOpen, onRestore,
    onDuplicate, onTrash, onReplace, voteRunning, voteHint, voteTotal, timerRunning,
    timerHint, timerLeft, setVoteOpen, setTimerOpen, setFollowOpen, setAgentOpen,
    roomAgent, canAssignAgent, hasRoomAgentHistory, onOpenRoomAgent, onOpenAgentSettings,
    setAppsOpen, onReact, toggleFollow, myFollowers, visiblePresence, me,
    identity, roleLine, renameSelf, theme, setTheme, calm, setCalm, setAccountOpen,
    setAuthOpen, onSignOut, saveState, toggleInspector, setPresentOpen, commentsOpen, setCommentsOpen, commentsUnread, addTemplate,
    templateRequest,
  } = props;

  useEffect(() => {
    if (templateRequest > 0) setMenu("templates");
  }, [templateRequest]);

  const self = visiblePresence.find((peer) => peer.self);
  const peers = visiblePresence.filter((peer) => !peer.self);
  const name = me?.name ?? self?.name ?? identity.name;
  const agentVisible = Boolean(roomAgent || canAssignAgent || hasRoomAgentHistory);

  const close = () => setMenu(null);
  useHeaderMenu(menu !== null, close);

  const commitTitle = (value: string) => {
    if (titleCancelled.current) {
      titleCancelled.current = false;
      setTitleDraft(null);
    } else {
      renameBoard(value);
    }
    setRenaming(false);
  };

  const templates = TEMPLATE_KEYS.map((key) => ({ key, label: t(TEMPLATE_LABEL_KEY[key]) }));

  /**
   * Handlers by command id. The registry names the action, this map is the only place
   * that knows which panel opens; the menu builder calls `ctx.run(id)`.
   */
  const actions: Record<string, () => void> = {
    "home.open": onOpenHome,
    "room.appearance": () => { close(); setAppearanceOpen(true); },
    "room.rename": () => {
      close();
      setRenaming(true);
    },
    "room.settings": () => {
      close();
      setSettingsOpen(true);
    },
    "room.properties": () => {
      close();
      toggleInspector();
    },
    "header.comments": () => {
      close();
      setCommentsOpen(!commentsOpen);
    },
    "room.access": () => {
      close();
      if (canShare) setShareOpen(true);
      else copyShareLink();
    },
    "room.externalAgent": () => {
      close();
      if (props.canConnectExternalAgent) setExternalAgentRoom(boardId);
    },
    "room.versions": () => {
      close();
      openVersions();
    },
    "room.roomSettings": () => {
      close();
      setRoomSettingsOpen(true);
      void loadVersions();
    },
    "room.export": () => {
      close();
      setExportOpen(true);
    },
    "room.restore": () => {
      close();
      onRestore();
    },
    "room.duplicate": () => {
      close();
      onDuplicate();
    },
    "room.copyLink": () => {
      close();
      copyShareLink();
    },
    "room.template": () => setMenu("templates"),
    "room.apps": () => {
      close();
      setAppsOpen(true);
    },
    "room.replace": () => {
      close();
      setConfirmReplace(true);
    },
    "room.trash": () => {
      close();
      onTrash();
    },
    "run.timer": () => {
      close();
      setTimerOpen(true);
    },
    "run.vote": () => {
      close();
      setVoteOpen(true);
    },
    "run.presentation": () => {
      close();
      // With slides the row starts the show; an editor on an empty deck opens the
      // panel on its empty state. A reader on an empty deck never reaches this action.
      if (slideCount > 0) requestPresentStart();
      else if (canFacilitate) setPresentOpen(true);
    },
    "run.follow": () => {
      close();
      setFollowOpen(true);
    },
    "agent.open": () => {
      close();
      onOpenRoomAgent();
    },
    "agent.ask": () => {
      close();
      setAgentOpen(true);
    },
    "agent.settings": () => {
      close();
      onOpenAgentSettings();
    },
    "invite.open": () => {
      close();
      if (canShare) setShareOpen(true);
      else if (props.canConnectExternalAgent) setExternalAgentRoom(boardId);
      else copyShareLink();
    },
  };
  reactionCommands().forEach((command, index) => {
    actions[command.id] = () => {
      close();
      const reaction = REACTIONS[index];
      if (reaction) onReact(reaction.emoji);
    };
  });

  const ctx: ChromeContext = {
    can: {
      rename: !writeBlocked,
      export: canExport || canBackup,
      import: canImport,
      duplicate: canDuplicate,
      delete: canDelete,
      access: canShare,
      manage: props.canManage,
      externalAgent: props.canConnectExternalAgent,
      facilitate: canFacilitate,
      deckSlides: slideCount > 0,
      agents: agentVisible,
      askAgents: canAskAgents,
      apps: canUseApps,
      signedIn: Boolean(me),
      support: false,
      templates: !writeBlocked,
    },
    run: (id) => actions[id]?.(),
  };
  // The search dispatches chrome commands here instead of holding a second copy of
  // every handler; this menu owns the room, Run, Agent and Invite rows (T7).
  useChromeSurfaceRegistration("topbar", ctx);

  const loadVersions = useCallback(async () => {
    setVersionsLoading(true);
    setVersionsError(false);
    try {
      setVersionList(await versionsApi.list(boardId));
    } catch {
      setVersionsError(true);
    } finally {
      setVersionsLoading(false);
    }
  }, [boardId]);

  const openVersions = () => {
    setVersionsOpen(true);
    void loadVersions();
  };

  const saveVersion = async (name: string) => {
    try {
      await versionsApi.save(boardId, name);
      notify("success", { body: t("version.saved", { name }) });
      await loadVersions();
    } catch {
      notify("error", { body: t("version.saveError") });
    }
  };

  const deleteVersion = async (version: VersionSummary) => {
    try {
      await versionsApi.remove(boardId, version.id);
      notify("success", { body: t("version.deleted", { name: version.name }) });
      await loadVersions();
    } catch {
      notify("error", { body: t("version.deleteError") });
    }
  };

  const toggleVersions = async (enabled: boolean) => {
    try {
      await versionsApi.setEnabled(boardId, enabled);
      await loadVersions();
      props.onAppearanceSaved();
    } catch {
      notify("error", { body: t("roomSettings.toggleError") });
    }
  };

  const copyVersionLink = (version: VersionSummary) => {
    void navigator.clipboard
      ?.writeText(window.location.origin + versionLink(boardSlug ?? "", version.id))
      .catch(() => {});
    notify("success", { body: t("version.linkCopied") });
  };

  const startCreateRoom = (version: VersionSummary) => {
    createKey.current = crypto.randomUUID();
    setCreateFailed(false);
    setCreateRoomFor(version);
  };

  const confirmCreateRoom = async (name: string) => {
    if (!createRoomFor) return;
    setCreateBusy(true);
    setCreateFailed(false);
    try {
      const result = await versionsApi.duplicate(boardId, createRoomFor.id, {
        name,
        idempotencyKey: createKey.current,
      });
      window.location.assign(
        result.board.slug ? roomLink(result.board.slug) : "/",
      );
    } catch {
      setCreateFailed(true);
    } finally {
      setCreateBusy(false);
    }
  };

  const unreadLabel = commentsUnread ? t("board.unreadComments", { n: commentsUnread }) : undefined;
  const roomItems = roomMenuRows(ctx, t, unreadLabel, commentsOpen, {
    png: canExport, pdf: props.canExportPdf, backup: canBackup,
  });
  const runCommands = menuCommands(["run"], ctx);
  // The run row's second line names the deck it will start (ADR-337 amendment).
  const runItems = menuItemsFrom(runCommands, ctx, t).map((item) => {
    if (!("commandId" in item) || item.commandId !== "run.presentation") return item;
    return {
      ...item,
      hint: item.disabled
        ? item.hint
        : t("deck.runHint", { count: count("slides", slideCount) }),
    };
  });
  const agentCommands = menuCommands(["agent"], ctx);
  const isLive = voteRunning || timerRunning;
  const timerDanger = timerRunning && timerLeft <= 10;

  return (
    <>
      {versionsOpen && (
        <VersionsDialog
          open
          boardTitle={title}
          list={versionList}
          loading={versionsLoading}
          error={versionsError}
          currentUserId={me?.id ?? null}
          canCreateRoom={props.canManage && Boolean(versionList?.canCreateRoom)}
          onRetry={() => void loadVersions()}
          onSave={(name) => void saveVersion(name)}
          onOpen={(version) => window.location.assign(versionLink(boardSlug ?? "", version.id) + `&lang=${lang}`)}
          onExport={(version) => window.location.assign(versionLink(boardSlug ?? "", version.id) + `&lang=${lang}&export=1`)}
          onCopyLink={copyVersionLink}
          onCreateRoom={startCreateRoom}
          onDelete={(version) => void deleteVersion(version)}
          onClose={() => setVersionsOpen(false)}
        />
      )}
      {roomSettingsOpen && (
        <RoomSettingsDialog
          open
          boardId={boardId}
          roomSlug={boardSlug}
          roomTitle={title}
          versionsEnabled={versionList?.enabled ?? false}
          versionCount={versionList?.versions.length ?? 0}
          canManage={props.canManage}
          onToggleVersions={(enabled) => void toggleVersions(enabled)}
          onOpenVersions={() => {
            setRoomSettingsOpen(false);
            openVersions();
          }}
          agentSummary={props.canConnectExternalAgent ? t("roomSettings.agentConnected") : null}
          onConfigureAgent={() => {
            setRoomSettingsOpen(false);
            setExternalAgentRoom(boardId);
          }}
          onDisableAgent={() => {
            setRoomSettingsOpen(false);
            setExternalAgentRoom(boardId);
          }}
          onAddressChanged={props.onAppearanceSaved}
          onClose={() => setRoomSettingsOpen(false)}
        />
      )}
      {createRoomFor && (
        <VersionCreateRoomDialog
          open
          roomTitle={title}
          teamName={props.teamName}
          version={createRoomFor}
          busy={createBusy}
          failed={createFailed}
          onConfirm={(name) => void confirmCreateRoom(name)}
          onClose={() => {
            setCreateRoomFor(null);
            setCreateFailed(false);
          }}
        />
      )}
      {props.canConnectExternalAgent && externalAgentRoom === boardId && (
        <ExternalAgentDialog
          boardId={boardId}
          onClose={() => setExternalAgentRoom(null)}
          onSeePlans={() => {
            setExternalAgentRoom(null);
            props.onOpenBilling();
          }}
        />
      )}
      {appearanceOpen && <RoomAppearance boardId={boardId} onClose={() => setAppearanceOpen(false)}
        onSaved={props.onAppearanceSaved} />}
      <header
      className={`topbar${narrow ? " is-narrow" : ""}${quiet ? " is-quiet" : ""}`}
    >
        <a href={props.homeHref} onClick={() => recordChromeUse("home.open")} className="topbar-mark topbar-wide-only"
          aria-label={t("board.allBoards")} title={t("board.allBoards") + " · G R"}>
          <BrandMark size={24} />
        </a>

        <div className="topbar-left">
          <BoardTitleMenu
            title={title} icon={props.boardIcon}
            path={props.teamName ?? orgName}
            pathHref={props.teamHref}
            renaming={renaming}
            draft={titleDraft ?? title}
            onDraft={setTitleDraft}
            onCommit={commitTitle}
            onCancel={() => {
              titleCancelled.current = true;
              setTitleDraft(null);
              setRenaming(false);
            }}
            open={menu === "board"}
            onOpen={(open) => setMenu(open ? "board" : null)}
            readOnly={writeBlocked}
            items={roomItems}
        subtitle={props.versionOrigin
          ? t("version.origin", {
              name: props.versionOrigin.versionName,
              date: new Date(props.versionOrigin.savedAt).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short" }),
            })
          : undefined}
            unreadCount={commentsUnread}
            unreadLabel={unreadLabel}
          />
          <SaveLine saveState={saveState} readOnly={readOnly} canComment={props.canComment} />
        </div>

        {/* The centre of the header stays empty: identity left, session right. */}
        <div className="topbar-spacer" />

        <div className="topbar-right">
          <PeopleMenu
            open={menu === "people"}
            onOpen={(open) => setMenu(open ? "people" : null)}
            peers={peers}
            self={self}
            boardId={boardId}
            role={role}
            narrow={narrow}
            followTarget={props.follow.target}
            onToggleFollow={toggleFollow}
            myFollowers={myFollowers}
            onFollow={() => {
              close();
              setFollowOpen(true);
            }}
          />

          <span className="topbar-anchor" ref={runAnchor}>
            <Button
              variant="ghost"
              icon="play"
              iconEnd={narrow ? undefined : "chevron-down"}
              className={isLive ? "run-trigger is-live" : "run-trigger"}
              aria-label={t("facilitation.menu")}
              aria-haspopup="menu"
              aria-expanded={menu === "run"}
              onClick={() => setMenu(menu === "run" ? null : "run")}
            >
              {!narrow && t("facilitation.menu")}
              {narrow && isLive && <span className="topbar-dot" aria-hidden="true" />}
            </Button>
            {menu === "run" && (
              <Menu
                label={t("facilitation.menu")}
                width={288}
                onClose={close}
                items={runItems}
              >
                <div className="menu-reactions" role="group" aria-label={t("reactions.title")}>
                  {reactionCommands().map((command: ChromeCommand, index) => {
                    const reaction = REACTIONS[index];
                    if (!reaction) return null;
                    return (
                      <button
                        key={command.id}
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className="menu-reaction"
                        data-command={command.id}
                        aria-label={t(reaction.key)}
                        title={t(reaction.key)}
                        onClick={() => command.run(ctx)}
                      >
                        {reaction.emoji}
                      </button>
                    );
                  })}
                </div>
              </Menu>
            )}
            {!narrow && timerRunning && (
              <button
                type="button"
                className={timerDanger ? "session-chip is-danger" : "session-chip"}
                aria-label={`${t("facilitation.timer.button")}: ${timerHint}`}
                title={timerHint}
                onClick={() => setTimerOpen(true)}
              >
                {formatRemaining(timerLeft)}
              </button>
            )}
            {!narrow && voteRunning && (
              <button
                type="button"
                className="session-chip"
                aria-label={`${t("facilitation.vote.button")}: ${voteHint}`}
                title={voteHint}
                onClick={() => setVoteOpen(true)}
              >
                {voteTotal > 0
                  ? t("facilitation.vote.chip", { n: voteTotal })
                  : t("facilitation.vote.button")}
              </button>
            )}
          </span>

          {agentVisible && (
            <span className="topbar-anchor topbar-wide-only" ref={agentAnchor}>
              <Button
                variant="ghost"
                icon="agent"
                iconEnd="chevron-down"
                className="agent-trigger"
                aria-haspopup="menu"
                aria-expanded={menu === "agent"}
                onClick={() => setMenu(menu === "agent" ? null : "agent")}
              >
                {t("roomAgent.menu")}
                {roomAgent?.status && (
                  <span className={`agent-trigger-dot ${roomAgent.status}`} aria-hidden="true" />
                )}
              </Button>
              {menu === "agent" && (
                <Menu
                  label={t("roomAgent.menu")}
                  width={272}
                  onClose={close}
                  items={menuItemsFrom(agentCommands, ctx, t)}
                />
              )}
            </span>
          )}

          <Tooltip
            label={copied ? t("board.copied") : canShare ? t("share.title") : props.canConnectExternalAgent ? t("externalAgent.title") : t("board.copyLinkTitle")}
            align="end"
          >
            <Button
              variant="primary"
              icon={copied ? "check" : "share"}
              className="topbar-invite"
              aria-label={t("board.share")}
              onClick={() => inviteCommand.run(ctx)}
            >
              <span className="topbar-invite-label">{t("board.share")}</span>
            </Button>
          </Tooltip>

          {props.anonymousLink && (
            <>
              <span className="guest-you">{t("guest.you", { name: identity.name })}</span>
              <a className="guest-signup" href={`/?signup=1&lang=${lang}`}>{t("guest.signup")}</a>
            </>
          )}
          <AccountMenu
            open={menu === "account"}
            onOpen={(open) => setMenu(open ? "account" : null)}
            name={name}
            self={self}
            color={identity.color}
            signedIn={Boolean(me)}
            handle={me?.handle ?? ""}
            roleLine={roleLine}
            identityName={identity.name}
            onRenameSelf={renameSelf}
            onSessions={() => setSessionsOpen(true)}
            onSignIn={() => setAuthOpen(true)}
            onSignOut={onSignOut}
            onAllRooms={onOpenHome}
            onOrg={() => setAccountOpen(true)}
            theme={theme}
            setTheme={setTheme}
            calm={calm}
            setCalm={setCalm}
            lang={lang}
            setLang={setLang}
            narrow={narrow}
            agentAvailable={agentVisible}
            onAgent={onOpenRoomAgent}
            onSearch={(returnTo) => openCommandSearch(returnTo)}
          />
        </div>
      </header>

      {menu === "templates" && (
        <span className="topbar-templates-anchor" ref={templateAnchor}>
          <Popover title={t("board.templates")} width={320} onClose={close}>
            <p className="muted topbar-hint">
              {writeBlocked ? t("iam.readOnly") : t("more.templatesHint")}
            </p>
            <div className="topbar-template-list">
              {templates.map((template) => (
                <Button
                  key={template.key}
                  variant="secondary"
                  size="default"
                  className="topbar-template"
                  disabled={writeBlocked}
                  onClick={() => {
                    addTemplate(template.key);
                    close();
                  }}
                >
                  <Icon name="template" size={16} />
                  {template.label}
                </Button>
              ))}
            </div>
          </Popover>
        </span>
      )}

      {planFrozen && (
        <div className="plan-frozen-bar" role="status">
          <span>{t("billing.frozenRoom")}</span>
          <Button size="compact" variant="ghost" onClick={onOpenBilling}>
            {t("billing.seePlans")}
          </Button>
        </div>
      )}
      {confirmReplace && (
        <ConfirmDialog
          title={t("board.replaceHeading")}
          confirmLabel={t("board.replaceAction")}
          onCancel={() => setConfirmReplace(false)}
          onConfirm={() => {
            setConfirmReplace(false);
            onReplace();
          }}
        >
          {t("board.replaceConfirm")}
        </ConfirmDialog>
      )}
      <SessionsDialog
        open={sessionsOpen}
        onClose={() => setSessionsOpen(false)}
        onCurrentRevoked={() => {
          setSessionsOpen(false);
          onSignOut();
        }}
      />
    </>
  );
}

export type { MenuView };
