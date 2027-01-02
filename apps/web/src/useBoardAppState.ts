import type { FacilitationTab } from "./FacilitationPanel";
import { homeAction } from "./homeAction";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useBoard,
  type BoardFragment,
  type ConnectorOptions,
  type StyleSnapshot,
} from "@remo/doc";
import { rigidWaypoints, type StickySide } from "@remo/model";
import { useBoardEditing } from "./useBoardEditing";
import { usePeekReset } from "./usePeekReset";
import { downloadOriginal } from "./apiFiles";
import { useBoardContextMenu } from "./useBoardContextMenu";
import { useObjectMenuKey } from "./useObjectMenuKey";
import { recordChromeUse } from "./chromeUse";
import { useBoardHeader } from "./useBoardHeader";
import { currentRoom, loadIdentity, type Identity } from "./identity";
import { useCursorIdentity } from "./useCursorIdentity";
import { useI18n } from "./i18n";
import { useRoomAgent } from "./useRoomAgent";
import { useInfoCard } from "./useInfoCard";
import { useApplyAgentPlan } from "./useApplyAgentPlan";
import { useTidyCommand } from "./useTidyCommand";
import { useBoardCommands } from "./useBoardCommands";
import { useGatherSelection } from "./useGatherSelection";
import { useBoardVote } from "./useBoardVote";
import { useFollowAttention } from "./useFollowAttention";
import { useBoardAccess } from "./useBoardAccess";
import { useVersionPasteNotice } from "./versionPaste";
import { useBoardKeyboard } from "./useBoardKeyboard";
import { useBoardSession, useRoomDocument } from "./useBoardSession";
import { useBoardTemplates } from "./useBoardTemplates";
import { useBoardNavigation } from "./useBoardNavigation";
import { boardHomeLinks } from "./boardHome";
import { useNewObjectEditing } from "./useNewObjectEditing";
import { useBoardHistory } from "./useBoardHistory";
import { useBoardTools } from "./useBoardTools";
import { rememberedRouting } from "./toolDefaults";
import { useBoardChrome } from "./useBoardChrome";
import { useSharedTimer } from "./useSharedTimer";
import { cameraStore } from "./cameraStore";
import { PASTE_FRAGMENT_EVENT } from "./textFormatEvents";
import { useNotice } from "./useNotice";
import { useLiveSelection } from "./liveSelection";
import { api } from "./api";
import { DEFAULT_SETTINGS, loadSettings, type BoardSettings } from "./settings";

/**
 * Everything `BoardApp` holds before it renders: the document, the person, the room's
 * access and the panels' open state.
 *
 * The split exists because the component reached the file-size limit (ADR-093) with a
 * header, a canvas and six overlays around it. Moving the state into one hook keeps the
 * component a description of the screen and leaves the effects together, where the
 * order in which they run is visible in one file. Behaviour is unchanged: the same
 * hooks, in the same order, called once per mounted board.
 */
export function useBoardAppState() {
  const { t, count, typeName, lang, setLang } = useI18n();
  const [chosenIds, setSelectedIds] = useState<string[]>([]);
  const [focusedWaypoint, setFocusedWaypoint] = useState<{
    connectorId: string;
    waypointId: string;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const { notice, showNotice } = useNotice();
  const requestDelete = useCallback((ids: readonly string[]) => {
    if (ids.length) setPendingDelete([...ids]);
  }, []);
  const [identity, setIdentity] = useState<Identity>(() => loadIdentity());
  const [cameraEpoch, setCameraEpoch] = useState(0);
  /** Where the last context menu was opened, so a command that needs a point can use it. */
  const menuPoint = useRef<{ x: number; y: number } | null>(null);
  const [settings, setSettings] = useState<BoardSettings>(() => loadSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [templateRequest, setTemplateRequest] = useState(0);
  const [shareOpen, setShareOpen] = useState(() => Boolean(homeAction("invite")));
  const [exportOpen, setExportOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountTab, setAccountTab] = useState<"people" | "audit" | "agents">("people");
  const openAccount = useCallback((tab: "people" | "audit" | "agents" = "people") => {
    setAccountTab(tab);
    setAccountOpen(true);
  }, []);
  const [agentOpen, setAgentOpen] = useState(() => Boolean(homeAction("agent")));
  const roomId = currentRoom();
  const tidy = useTidyCommand({ openAgents: () => setAgentOpen(true) });
  const [facilitationTab, setFacilitationTab] = useState<FacilitationTab | null>(null);
  const toggleFacilitation = useCallback((tab: FacilitationTab, open: boolean) => {
    setFacilitationTab(current => open ? tab : current === tab ? null : current);
  }, []);
  const timerOpen = facilitationTab === "timer", followOpen = facilitationTab === "follow";
  const voteOpen = facilitationTab === "vote", presentOpen = facilitationTab === "show";
  const setTimerOpen = useCallback((open: boolean) => toggleFacilitation("timer", open), [toggleFacilitation]);
  const setFollowOpen = useCallback((open: boolean) => toggleFacilitation("follow", open), [toggleFacilitation]);
  const setVoteOpen = useCallback((open: boolean) => toggleFacilitation("vote", open), [toggleFacilitation]);
  const setPresentOpen = useCallback((open: boolean) => toggleFacilitation("show", open), [toggleFacilitation]);
  const [appsOpen, setAppsOpen] = useState(false);
  /** A counter, not a boolean: the rail asks the comments panel to start placement. */
  const [commentRequest, setCommentRequest] = useState(0);
  const {
    me, setMe, sessionReady, linkOnly,
    orgs,
    refreshOrgs,
    access,
    refreshAccess,
    boardOrgId,
    boardTeam, boardIcon,
    boardTitle,
    boardSlug,
    boardVersionOrigin,
    authOpen, setAuthOpen,
    canShare,
    canExport,
    canBackup,
    canImport,
    canAskAgents,
    canFacilitate,
    canManage,
    canTransfer,
    denied,
  } = useBoardAccess();
  const board = useRoomDocument(roomId, access, me?.id ?? null);
  const { widgets, kanbanStates, title, groupNames, tags, allowBringEveryone, answersVisible } = useBoard(board);
  const selectedIds = useLiveSelection(chosenIds, widgets);
  const { renameSelf, forgetAccountName } = useCursorIdentity({ accountName: me?.name, setIdentity });
  /** Leave the board for the organisation home: the board unmounts with the address. */
  const orgSlug = orgs.find(org => org.id === boardOrgId)?.slug;
  const { homeHref, teamHref } = boardHomeLinks({ orgSlug, teamId: boardTeam?.id });
  const openHome = useCallback(() => window.location.assign(homeHref), [homeHref]);

  const {
    connection,
    status,
    synced,
    saveState,
    presence, visiblePresence,
    authorised,
  } = useBoardSession({ board, identity, accountId: me?.id ?? null, accountHandle: me?.handle ?? null, access, refreshAccess,
    setNotice: showNotice, setAuthOpen, t });
  const { openBoard, copyObjectLink, revealWidget } = useBoardNavigation({
    widgets, settled: synced || status !== "connected",
    setSelectedIds,
    setCamera: cameraStore.update,
    notify: showNotice,
    t,
  });
  const readOnly = !authorised || !access?.capabilities.includes("board.edit");
  // Two different reasons stop writes: access, and the offline queue limit.
  const writeBlocked = readOnly || saveState.blocked;
  const roomAgent = useRoomAgent({
    board, widgets, selectedIds, roomId, boardTitle: title || boardTitle || "",
    canEdit: !writeBlocked,
    accountId: me?.id ?? null, synced,
    identityKey: `${me?.id ?? ""}:${access?.aclVersion ?? 0}`,
    openSettings: () => openAccount("agents"),
  });
  /** One voting session, shared by the panel and the chips on the board (ADR-115). */
  const { vote, cast, withdraw } = useBoardVote({
    boardId: currentRoom(), viewer: `${me?.id}/${linkOnly}/${denied}`,
    connection,
    t,
  });
  /**
   * Why the rail is off, in words.
   *
   * A dimmed tool must say what stops it (§10.2, Р1): view-only access and a full offline
   * queue are different problems with different answers.
   */
  const blockedHint = readOnly ? t("tool.readOnly") : t("sync.blocked");
  /**
   * The bottom-centre slot belongs to one plate at a time.
   *
   * While a voting session runs — or its results are still unpublished, so the line
   * stays on the board — the hint is not rendered, and the line never has to dodge it
   * (§10.4, Н1/Н3).
   */
  const hintAllowed = !(vote.active && (vote.running || !vote.active.publishedAt));
  /**
   * Last fragment copied in this tab.
   *
   * The system clipboard is the real transport, but a LAN address served over
   * plain HTTP has no `navigator.clipboard.readText`, so the same tab keeps its own
   * copy and paste still works.
   */
  const clipboardFragment = useRef<BoardFragment | null>(null);
  /**
   * Style copied with "Copy style".
   *
   * Like the source product, this is a separate clipboard from the object clipboard:
   * pasting a style must not paste the object, and the system clipboard is for text.
   */
  const copiedStyle = useRef<StyleSnapshot | null>(null);
  /**
   * The last connector style used.
   *
   * A new line should look like the one before it, the way the source product
   * remembers: drawing five links in a row and re-picking the arrow five times is
   * busywork (ADR-031). The bar writes here whenever a connector property changes.
   */
  const lastConnector = useRef<ConnectorOptions>({
    shape: DEFAULT_SETTINGS.connectors.shape,
    routing: rememberedRouting() ?? undefined,
    arrow: DEFAULT_SETTINGS.connectors.arrow,
    strokeColor: DEFAULT_SETTINGS.connectors.colour,
    strokeStyle: DEFAULT_SETTINGS.connectors.dash,
    strokeWidth: DEFAULT_SETTINGS.connectors.width,
  });
  /**
   * Settings are a starting point, not a straitjacket: a new connector takes the
   * tuned defaults, then remembers whatever the person changes on it.
   */
  useEffect(() => {
    lastConnector.current = {
      ...lastConnector.current,
      shape: settings.connectors.shape,
      routing: rememberedRouting() ?? lastConnector.current.routing,
      arrow: settings.connectors.arrow,
      strokeColor: settings.connectors.colour,
      strokeStyle: settings.connectors.dash,
      strokeWidth: settings.connectors.width,
    };
  }, [settings.connectors]);
  const { editingId, editingSide, setEditingId, setEditingSide, editWithSide } = useBoardEditing(board);
  usePeekReset(board, widgets, selectedIds, editingId);
  /** `⋯` on a bar opens the selection's menu; the menu is set up further down (ADR-321). */
  const openObjectMenuRef = useRef<(at: HTMLElement | { x: number; y: number }) => void>(() => {});

  const {
    follow,
    dispatchFollow, startFollow,
    followInvite,
    setFollowInvite,
    myFollowers,
    followerNames,
    otherPeers,
    toggleFollow,
    stopFollowers,
    bringEveryone,
  } = useFollowAttention({
    presence, guest: linkOnly,
    identity,
    connection,
    allowBringEveryone,
    setNotice: showNotice,
    setFollowOpen,
    t,
  });

  const {
    timerWidget,
    currentTimerPhase,
    timerLeft,
    timerSetBy,
    startSharedTimer,
    pause,
    resume,
    extend,
    reset,
  } = useSharedTimer({ board, widgets, identity, me, setSelectedIds, closePanel: () => setTimerOpen(false) });

  const header = useBoardHeader({
    access,
    me,
    setMe,
    orgs,
    boardOrgId: boardOrgId ?? null, title: title || boardTitle || "",
    vote,
    timerWidget,
    timerPhase: currentTimerPhase,
    timerLeft,
    refreshAccess,
    setAgentOpen,
    showNotice,
    t,
    lang,
    setLang,
  });

  const {
    commentsOpen,
    setCommentsOpen,
    setCommentsUnread,
    reactionRequest,
    react,
    restoreRequest,
    requestRestore,
    trashOpen,
    setTrashOpen,
    trashBoard,
    signOut,
    duplicateBoard,
  } = header;

  /** Signing out returns this browser to its guest name (ADR-149). */
  const signOutAndForgetName = useCallback(async () => {
    await signOut();
    forgetAccountName();
  }, [signOut, forgetAccountName]);

  /** Imported content is re-framed; remote edits never move the camera. */
  const applyImportedCamera = useCallback(() => setCameraEpoch((n) => n + 1), []);

  const {
    titleDraft,
    setTitleDraft,
    titleCancelled,
    renameBoard,
    copied,
    copyShareLink,
    shareFallback,
    closeShareFallback,
    inspectorOpen,
    toggleInspector, openInspector, closeInspector,
  } = useBoardChrome({ board, t, boardSlug });

  /**
   * One side panel at a time (ADR-266 §5, T8): properties and comments share the right
   * edge; the agent panel is the third. Opening one closes the other two. The functions
   * live here because the header, the bars and the canvas all ask the same question.
   */
  const openProperties = useCallback(() => {
    setCommentsOpen(false);
    roomAgent.panelProps.onClose();
    openInspector();
  }, [openInspector, roomAgent.panelProps, setCommentsOpen]);
  const closeProperties = useCallback(() => {
    closeInspector();
  }, [closeInspector]);
  const toggleProperties = useCallback(() => {
    if (inspectorOpen) closeInspector();
    else openProperties();
  }, [closeInspector, inspectorOpen, openProperties]);
  const setCommentsPanel = useCallback(
    (value: boolean) => {
      if (value) {
        closeInspector();
        roomAgent.panelProps.onClose();
      }
      setCommentsOpen(value);
    },
    [closeInspector, roomAgent.panelProps, setCommentsOpen],
  );
  const openAgentPanel = useCallback(() => {
    closeInspector();
    setCommentsOpen(false);
    roomAgent.openPanel();
  }, [closeInspector, roomAgent.openPanel, setCommentsOpen]);
  const { addTemplate, replaceBoard } = useBoardTemplates({
    board,
    widgets,
    access,
    boardTitle,
    synced, status, attempted: connection !== null,
    setSelectedIds,
    reframe: applyImportedCamera,
    langReady: sessionReady && (!me || !me.preferences?.lang || me.preferences.lang === lang),
  });

  // Keyboard handling lives below the commands it invokes (see `onKeyDown`).
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const widget of widgets) map.set(widget.type, (map.get(widget.type) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [widgets]);
  const onCursor = useCallback(
    (cursor: { x: number; y: number } | null) => connection?.setCursor(cursor),
    [connection],
  );
  const { undo, redo, forceRender, outsideUndo, outsideRedo } = useBoardHistory(board, showNotice);
  const { info, openInfo, closeInfo } = useInfoCard(typeName, t);

  const gatherSelection = useGatherSelection({
    board,
    setSelectedIds, openInspector,
    notice: showNotice,
    title: t("board.frameTitle"),
    emptyMessage: t("selection.gather.none"),
    skippedMessage: (count) => t("selection.gather.skipped", { n: String(count) }),
  });

  const versionPasteNotice = useVersionPasteNotice(board);
  const commands = useBoardCommands({
    board,
    widgets,
    selectedIds,
    kanbanStates,
    settings,
    clipboardFragment,
    lastConnector,
    styleClipboard: copiedStyle,
    setSelectedIds,
    setEditingId: editWithSide,
    openInfo,
    menuPoint,
    requestDelete,
    copyLink: copyObjectLink,
    actor: { id: me?.id ?? null, name: me?.name ?? identity.name },
    canManage,
    refuseUnlock: (authorName) =>
      showNotice(t("lock.refused", { name: authorName || t("lock.authorUnknown") })),
    onTidy: tidy.start,
    t,
    lang,
    openProperties,
    openObjectMenu: (anchor) => openObjectMenuRef.current(anchor),
    notice: showNotice,
    notifyPaste: versionPasteNotice,
    downloadOriginal: canExport ? (fileId) => downloadOriginal(fileId) : undefined,
    blocked: readOnly ? "iam.readOnly" : writeBlocked ? "sync.blocked" : undefined,
  });

  const {
    textOf,
    deltaOf,
    onSetText,
    moveMany, moveToCell,
    patchConnector,
    selectionLocked,
    resizeSelection,
    rotateSelection,
    onMoveCard,
    onAddCard,
    onAddColumn,
    addSticky,
    addStickyStack,
    addText,
    addCardFromSelection,
    canJoinSelection,
    addShape,
    addFrame,
    addTable,
    addKanban,
    connectSelection,
    onConnect,
    copyIds,
    pasteSelection,
    duplicateIds,
    commandContext,
    addConnectedNote,
    stickyActions,
    noteMarks,
    connectorActions,
    arrangeActions,
    applyTone,
    applyLineBlock,
    onAddWaypoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onReattachEnd,
  } = commands;

  const applyPlan = useApplyAgentPlan({
    board,
    author: me?.name ?? identity.name,
    setSelectedIds,
  });

  const { addStickyAndEdit, addTextAndEdit, addShapeAndEdit, finishEditing } = useNewObjectEditing({
    board,
    addSticky,
    addText,
    addShape,
    setEditingId: editWithSide,
  });

  const { rail, run: runTool, cancelArmed, creationTool, suggestSeries } = useBoardTools({
    widgets,
    selectedIds,
    kanbanStates,
    writeBlocked,
    blockedHint,
    canComment: Boolean(access?.capabilities.includes("board.comment")),
    canUndo: (!writeBlocked && board.canUndo) || outsideUndo,
    canRedo: (!writeBlocked && board.canRedo) || outsideRedo,
    undo,
    redo,
    canConnect: canJoinSelection,
    connectSelection,
    createSticky: addStickyAndEdit,
    createStickyStack: addStickyStack,
    createText: addTextAndEdit,
    createShape: addShape,
    createFrame: () => addFrame(t("board.frameTitle")),
    createCard: addCardFromSelection,
    openComment: () => setCommentRequest((value) => value + 1),
    notify: showNotice,
    setSelectedIds,
    setConnectorRouting: (routing) => {
      lastConnector.current = { ...lastConnector.current, routing };
    },
  });

  /** A double-click opens; closing goes through the empty-sticky rule. */
  const editWidget = useCallback(
    (id: string | null, side?: StickySide) => {
      if (id) editWithSide(id, side);
      else {
        setEditingSide("front");
        finishEditing();
      }
    },
    [editWithSide, finishEditing],
  );

  // An existing inline editor would keep writing past the offline limit; close it
  // when input becomes blocked so the visible state matches what the user may do.
  useEffect(() => {
    if (writeBlocked) finishEditing();
  }, [finishEditing, writeBlocked]);

  /**
   * Our own fragment pasted into an open note becomes objects beside it (§5.4.2).
   *
   * The editor only reports that the clipboard is ours; the document and the clipboard
   * commands stay here, so the JSON is never inserted as characters.
   */
  useEffect(() => {
    const onPasteFragment = () => {
      const widget = editingId ? board.readWidget(editingId) : null;
      finishEditing();
      void pasteSelection(
        widget
          ? { x: widget.x + widget.width / 2 + 24, y: widget.y - widget.height / 2 }
          : undefined,
      );
    };
    document.addEventListener(PASTE_FRAGMENT_EVENT, onPasteFragment);
    return () => document.removeEventListener(PASTE_FRAGMENT_EVENT, onPasteFragment);
  }, [board, editingId, finishEditing, pasteSelection]);

  // Objects carry the name of whoever made them; the board does not sync names, it
  // only reads this one when stamping (ADR-046).
  useEffect(() => {
    board.author = identity.name;
  }, [board, identity.name]);

  // A focused point belongs to one selected line; anything else clears it.
  useEffect(() => {
    setFocusedWaypoint((previous) => {
      if (!previous) return null;
      const line = widgets.find((widget) => widget.id === previous.connectorId);
      if (!line || line.type !== "connector" || !selectedIds.includes(line.id)) return null;
      return rigidWaypoints(line).some((point) => point.id === previous.waypointId)
        ? previous
        : null;
    });
  }, [selectedIds, widgets]);

  useBoardKeyboard({
    board,
    writeBlocked,
    onTool: runTool, onDeck: () => { recordChromeUse("deck.open"); setPresentOpen(!presentOpen); },
    onHome: () => { recordChromeUse("home.open"); openHome(); },
    toolArmed: rail.activeTool !== null,
    onCancelTool: cancelArmed,
    onTone: applyTone,
    onLineBlock: applyLineBlock,
    onAgentUndo: roomAgent.undoAgentDraft,
    editingId,
    selectedIds,
    widgets,
    focusedWaypoint,
    setFocusedWaypoint,
    onDeleteWaypoint,
    onMoveWaypoint,
    commandContext,
    addConnectedNote,
    setEditingId: editWidget,
    setSelectedIds,
    forceRender,
    pasteSelection,
  });

  /** The armed shape tool as the canvas sees it (ADR-271). */
  /** Take an unprotected room: the first signed-in visitor becomes its owner. */
  const claimBoard = useCallback(async () => {
    try {
      await api.claim(currentRoom());
      await refreshAccess();
    } catch {
      // Already claimed by someone else, or the session expired: re-read the truth.
      await refreshAccess();
    }
  }, [refreshAccess]);

  const { menu, openMenu, closeMenu, axisDelete, cancelAxisDelete } = useBoardContextMenu({
    board,
    kanbanStates,
    commandContext,
    writeBlocked,
    copyIds,
    duplicateIds,
    pasteSelection,
    addCard: onAddCard,
    setSelectedIds,
    menuPoint,
    t,
    count,
    onNotice: showNotice,
  });
  // Under the button, like any menu a button opens; the menu flips above it near the
  // bottom edge and gives focus back to `⋯` on Escape (ContextMenu, T6).
  openObjectMenuRef.current = (at) => {
    const box = at instanceof HTMLElement ? at.getBoundingClientRect() : null;
    const point = box ? { x: box.left, y: box.bottom + 6 } : (at as { x: number; y: number });
    openMenu({ kind: "selection", ids: selectedIds }, { ...point, world: { x: 0, y: 0 } }, box ? (at as HTMLElement) : undefined);
  };
  useObjectMenuKey({ selectedIds, widgets, readOnly: writeBlocked, openRef: openObjectMenuRef });

  /** The shared timer's deadline while it runs; a pinned voting session ends with it. */
  const voteTimerEndsAt =
    currentTimerPhase === "running" ? (timerWidget?.timer?.endsAt ?? null) : null;

  return {
    board,
    widgets,
    kanbanStates,
    title,
    groupNames,
    tags,
    allowBringEveryone,
    answersVisible,
    t,
    selectedIds,
    setSelectedIds,
    focusedWaypoint,
    pendingDelete,
    setPendingDelete,
    notice,
    showNotice,
    identity,
    cameraEpoch,
    settings,
    setSettings,
    settingsOpen,
    setSettingsOpen,
    templateRequest,
    setTemplateRequest,
    shareOpen,
    setShareOpen,
    exportOpen,
    setExportOpen,
    accountOpen,
    setAccountOpen,
    accountTab,
    openAccount,
    agentOpen,
    setAgentOpen,
    tidy,
    timerOpen,
    setTimerOpen,
    followOpen,
    setFollowOpen,
    appsOpen,
    setAppsOpen,
    commentRequest,
    me,
    setMe,
    refreshOrgs,
    access,
    refreshAccess,
    boardOrgId,
    boardTeam, boardIcon,
    boardTitle,
    boardSlug,
    boardVersionOrigin,
    authOpen,
    setAuthOpen,
    canShare,
    canExport,
    canBackup,
    canImport,
    canAskAgents,
    canFacilitate,
    canManage,
    canTransfer,
    denied,
    anonymousLink: Boolean(sessionReady && !me && access?.allowed && linkOnly),
    renameSelf,
    openBoard,
    revealWidget,
    openHome, homeHref, teamHref,
    readOnly,
    connection,
    status,
    synced,
    saveState,
    visiblePresence,
    writeBlocked,
    roomAgent,
    vote,
    voteOpen,
    setVoteOpen,
    cast,
    withdraw,
    hintAllowed,
    editingId,
    editingSide,
    setEditingId,
    follow,
    dispatchFollow, startFollow,
    followInvite,
    setFollowInvite,
    myFollowers,
    followerNames,
    otherPeers,
    toggleFollow,
    stopFollowers,
    bringEveryone,
    timerWidget,
    currentTimerPhase,
    timerLeft,
    timerSetBy,
    startSharedTimer,
    pause,
    resume,
    extend,
    reset,
    header,
    facilitationTab, setFacilitationTab,
    presentOpen,
    setPresentOpen,
    commentsOpen,
    setCommentsOpen,
    setCommentsUnread,
    reactionRequest,
    react,
    restoreRequest,
    requestRestore,
    trashOpen,
    setTrashOpen,
    trashBoard,
    duplicateBoard,
    signOutAndForgetName,
    applyImportedCamera,
    titleDraft,
    setTitleDraft,
    titleCancelled,
    renameBoard,
    copied,
    copyShareLink,
    shareFallback,
    closeShareFallback,
    inspectorOpen,
    toggleInspector,
    openProperties,
    closeProperties,
    toggleProperties,
    setCommentsPanel,
    openAgentPanel,
    addTemplate,
    replaceBoard,
    counts,
    onCursor,
    info,
    closeInfo,
    applyPlan,
    addStickyAndEdit,
    addTextAndEdit,
    addShapeAndEdit,
    addTable,
    addKanban,
    rail,
    creationTool, suggestSeries,
    editWidget,
    claimBoard,
    menu,
    openMenu,
    closeMenu, axisDelete, cancelAxisDelete,
    voteTimerEndsAt,
    textOf,
    deltaOf,
    onSetText,
    moveMany,
    moveToCell,
    patchConnector,
    selectionLocked,
    resizeSelection,
    rotateSelection,
    onMoveCard,
    onAddCard,
    onAddColumn,
    canJoinSelection,
    connectSelection,
    onConnect,
    commandContext,
    addConnectedNote,
    stickyActions,
    noteMarks,
    connectorActions,
    arrangeActions,
    gatherSelection,
    onAddWaypoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onReattachEnd,
  };
}
