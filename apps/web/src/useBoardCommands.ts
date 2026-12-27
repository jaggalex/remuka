import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  MAX_SHAPE_HEIGHT,
  MIN_SHAPE_FONT,
  lineHeightFor,
  textCapFor,
  textClipped,
} from "@remo/canvas";
import type { Rect, ShapeKind } from "@remo/model";
import {
  addConnectorWaypoint,
  alignWidgets,
  copyFragment,
  copyScope,
  createConnectedNote,
  distributeWidgets,
  createConnector,
  createSticky,
  cutWidgets,
  deleteConnectorWaypoint,
  groupWidgets,
  linesOf,
  moveCard,
  moveConnectorWaypoint,
  moveSelectionToCell,
  moveWidgets,
  noteMarksOf,
  pasteFragment,
  reattachConnectorEnd,
  rotateWidgets,
  setConnectorProps,
  setConnectorRouting,
  setFillColor,
  setNoteFontSize,
  setShapeKind,
  setTextColor,
  ungroupWidgets,
  LOCAL_ORIGIN,
  setWidgetDelta,
  setWidgetText,
  swapConnectorEnds,
  type AlignEdge,
  type ConnectorPatch,
  type DistributeAxis,
  type NoteDirection,
  type WidgetPosition,
  type WidgetRect,
  transformSelection,
} from "@remo/doc";
import { copyNotice, cutNotice } from "./copyNotice";
import {
  backTextKey,
  chosenInk,
  kindOf,
  newId,
  linePresetStyle,
  stickyFill,
  type LinePreset,
  type StickySide,
  type TextDeltaOp,
  type ConnectorSide,
  type TurnOptions,
  type Widget,
} from "@remo/model";
import type { ArrangeBarActions } from "./ArrangeBar";
import type { ConnectorBarActions } from "./ConnectorBar";
import { mainLevel, sharedFillLevel, toneColor } from "./object-panel/colorWindowData";
import {
  decodeEnvelope,
  decodeFragment,
  encodeFragment,
  readClipboard,
  readClipboardImages,
  writeClipboard,
} from "./clipboard";
import { cameraStore } from "./cameraStore";
import { paintCards } from "./cardTone";
import { startConnectFrom } from "./connectModeStore";
import { hoveredPoint, startImageUploads } from "./imageIntake";
import { canEditNow } from "./accessSnapshot";
import { commandById, commandRefusal, isGroupable, selectionHasGroup, type CommandContext } from "./commands";
import { lockLine, selectedWidgets } from "./commandRefusal";
import { useBoardCreation } from "./useBoardCreation";
import type { BoardCommandDeps } from "./boardCommandDeps";
import { rememberRouting } from "./toolDefaults";
import { DEFAULT_FILL } from "./objectDefaults";
import { useTextFormatCommands } from "./useTextFormatCommands";
import { useSelectedCommand, useSelectionMetrics } from "./selection-ui/commandExecution";
import { useStickyActions } from "./useStickyActions";

/**
 * Everything the UI can do to the board, in one hook (ADR-060).
 *
 * These callbacks were two thirds of `App.tsx`: each a thin, correct wrapper over a
 * document command, each needing the same board, selection and settings. Moving them out
 * leaves the app with state, effects, the menu and the JSX.
 */

export type { BoardCommandDeps } from "./boardCommandDeps";

export function useBoardCommands(deps: BoardCommandDeps) {
  const {
    board,
    widgets,
    selectedIds,
    kanbanStates,
    settings,
    clipboardFragment,
    lastConnector,
    styleClipboard,
    setSelectedIds,
    setEditingId,
    openInfo,
    menuPoint,
    copyLink,
    actor,
    canManage,
    refuseUnlock,
    onTidy,
  } = deps;

  /** The room as it is now: an open menu was built before a lock or a role that came later. */
  const live = useRef<CommandContext | null>(null);
  const askDelete = deps.requestDelete;
  const requestDelete = useCallback((ids: readonly string[]) => {
    const context = live.current && { ...live.current, ids };
    const refusal = context && commandRefusal(commandById("delete")!, context);
    if (!refusal) return askDelete(ids);
    const t = context.t;
    if (t) context.notice?.((context.blocked ? null : lockLine(selectedWidgets(context), context, t)) ?? t(refusal));
  }, [askDelete]);

  useSelectionMetrics(board, widgets, selectedIds);

  const {
    onAddCard,
    onAddColumn,
    nextSpot,
    addSticky,
    addStickyStack,
    addText,
    addCardFromSelection,
    canJoinSelection,
    addFrame,
    addShape,
    addTable,
    addKanban,
  } = useBoardCreation({
    board,
    widgets,
    selectedIds,
    kanbanStates,
    settings,
    setSelectedIds,
    startEditing: setEditingId,
    t: deps.t,
    lang: deps.lang,
  });

  const keyOf = useCallback(
    (id: string, side: StickySide = "front") => (side === "back" ? backTextKey(id) : id),
    [],
  );
  const textOf = useCallback(
    (id: string, side: StickySide = "front") => board.textOf(id, keyOf(id, side)),
    [board, keyOf],
  );
  const deltaOf = useCallback(
    (id: string, side: StickySide = "front") => board.deltaOf(id, keyOf(id, side)),
    [board, keyOf],
  );

  /**
   * Typing streams into the document; the editing session is one undo step.
   *
   * The note does **not** grow: it keeps its size and Auto text shrinks to fit
   * (ADR-027), which is why typing a lot into a sticky makes the letters smaller
   * instead of the note taller. A shape is a diagram node: when its text no longer fits
   * at the readable floor, the shape grows down (ADR-214) and the height merges into the
   * editing session, so the growth and the edit are one undo step (ADR-215).
   */
  const onSetText = useCallback(
    (id: string, delta: TextDeltaOp[], side: StickySide = "front", base?: TextDeltaOp[]) => {
      setWidgetDelta(board, id, delta, { side, base });
      // The back has no growth: the box is fixed and its text shrinks or clips.
      if (side !== "front") return;
      // The editor streams a delta on every keystroke; the shared text settles a moment
      // later. Measuring immediately reads a partial text, so the check waits for a
      // pause and then grows until the painter's own check says it fits (ADR-215).
      const pending = growthTimers.current.get(id);
      if (pending) clearTimeout(pending);
      growthHeights.current.set(id, board.readWidget(id)?.height ?? 0);
      growthTimers.current.set(
        id,
        setTimeout(() => {
          growthTimers.current.delete(id);
          const expected = growthHeights.current.get(id);
          growthHeights.current.delete(id);
          const current = board.readWidget(id);
          if (!current || current.type !== "shape" || current.cell || current.style?.fontSize) {
            return;
          }
          // A manual resize while the check was pending is a decision: it wins.
          if (expected != null && Math.abs(current.height - expected) > 0.5) return;
          const text = board.textOf(id);
          if (!text) return;
          const delta = board.deltaOf(id);
          const runs = delta
            .filter((op) => op.insert)
            .map((op) => ({ text: op.insert, ...op.attributes }));
          // A block text is taller than a plain one: headings, markers and indents all
          // add lines. The growth measures the same block layout the painter draws
          // (ADR-252 §7); without blocks the probe carries no `lines` and the old path
          // asks its old question.
          const lines = delta.some((op) => op.attributes?.block) ? linesOf(delta) : undefined;
          const cap = textCapFor(current, settings.notes.fontCap);
          let target = current.height;
          while (target < MAX_SHAPE_HEIGHT) {
            const probe = {
              ...current,
              height: target,
              content: text,
              runs: runs.length ? runs : undefined,
              ...(lines ? { lines } : {}),
            };
            if (textClipped(probe, cap, settings.text.fontFamily) !== true) break;
            target = Math.min(target + lineHeightFor(MIN_SHAPE_FONT), MAX_SHAPE_HEIGHT);
          }
          if (target <= current.height) return;
          board.transact(
            () => {
              const live = board.readWidget(id);
              if (!live || live.locked) return;
              // The box is centre-anchored on the canvas, so growing the height alone
              // would push the shape up as well; moving the centre by half the delta
              // keeps the top edge where the person put it and grows down (ADR-214).
              const grown = target - live.height;
              board.widgets.set(id, { ...live, y: live.y + grown / 2, height: target });
            },
            LOCAL_ORIGIN,
            { merge: true },
          );
        }, 120),
      );
    },
    [board, settings.notes.fontCap, settings.text.fontFamily],
  );

  const moveMany = useCallback(
    (positions: WidgetPosition[]) => moveWidgets(board, positions),
    [board],
  );

  /** A drop into a table cell: membership and the landing offset in one transaction. */
  const moveToCell = useCallback(
    (
      frameId: string,
      rowId: string,
      columnId: string,
      ids: string[],
      offset: { x: number; y: number },
    ) => moveSelectionToCell(board, frameId, ids, { rowId, columnId, offset }),
    [board],
  );

  /** Arrange the multi-selection: the bar above it is the only entry point. */
  const alignSelection = useCallback(
    (edge: AlignEdge) => alignWidgets(board, selectedIds, edge),
    [board, selectedIds],
  );

  const distributeSelection = useCallback(
    (axis: DistributeAxis) => distributeWidgets(board, selectedIds, axis),
    [board, selectedIds],
  );

  /** Commit a reshaped line: one gesture, one undo step. */
  const patchConnector = useCallback(
    (id: string, patch: ConnectorPatch) => setConnectorProps(board, [id], patch),
    [board],
  );

  const selectionLocked = useMemo(
    () => widgets.some((widget) => selectedIds.includes(widget.id) && widget.locked),
    [selectedIds, widgets],
  );

  /** One pending growth check per shape: typing streams, the measure waits for calm. */
  const growthTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** The height the widget had when the check was scheduled: a resize wins over text. */
  const growthHeights = useRef(new Map<string, number>());
  useEffect(() => {
    const timers = growthTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      growthHeights.current.clear();
    };
  }, []);

  const resizeSelection = useCallback(
    (rects: WidgetRect[], scale?: { from: Rect; kx: number; ky: number }) =>
      transformSelection(board, rects, scale),
    [board],
  );

  /**
   * Commit a turn: the model's placements, one transaction in the document (ADR-271).
   */
  const rotateSelection = useCallback(
    (ids: readonly string[], delta: number, options?: TurnOptions) =>
      rotateWidgets(board, ids, delta, options),
    [board],
  );

  const onMoveCard = useCallback(
    (kanbanId: string, cardId: string, columnId: string, swimlaneId: string, beforeCardId: string | null) =>
      moveCard(board, kanbanId, cardId, columnId, swimlaneId, beforeCardId),
    [board],
  );

  /**
   * A connector needs exactly two objects that can be connected. Cards inside a
   * kanban are not among them: the source product offers no anchor on a card and a
   * link between two cards has no useful meaning, so the button explains instead of
   * silently doing nothing.
   */
  const connectSelection = useCallback(() => {
    // One object starts a line to the next one clicked, the mode of a port (ADR-080, ADR-367).
    if (selectedIds.length === 1) {
      startConnectFrom(selectedIds[0]!);
      deps.notice?.(deps.t("connect.pickTarget"));
      return;
    }
    if (selectedIds.length !== 2) return;
    // The whole remembered style, routing included (ADR-241): a line made with «Соединить»
    // or the rail is the same kind of new line as one dragged by hand.
    createConnector(board, newId("conn"), selectedIds[0]!, selectedIds[1]!, {
      ...lastConnector.current,
    });
  }, [board, selectedIds, deps.notice, deps.t]);

  const onConnect = useCallback(
    (
      fromId: string,
      toId: string,
      sides: { startSide: ConnectorSide; endSide: ConnectorSide },
    ) =>
      createConnector(board, newId("conn"), fromId, toId, {
        ...lastConnector.current,
        startSide: sides.startSide,
        endSide: sides.endSide,
      }),
    [board],
  );

  /** Say what a copy could not take, so its absence is not a surprise (ADR-373). */
  const noteSkipped = useCallback(
    (ids: readonly string[]) => {
      const text = copyNotice(copyScope(board, ids).left, board.readWidgets(), ids, deps);
      if (text) deps.notice?.(text);
    },
    [board, deps.notice, deps.t, deps.lang],
  );

  /** Put these ids on the clipboard: groups expand and frame contents come along. */
  const toClipboard = useCallback(
    async (ids: string[]): Promise<boolean> => {
      const fragment = ids.length ? copyFragment(board, ids) : null;
      if (!fragment) return false;
      clipboardFragment.current = fragment;
      await writeClipboard(encodeFragment(fragment));
      return true;
    },
    [board],
  );

  const copyIds = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (!(await toClipboard(ids))) return false;
      noteSkipped(ids);
      return true;
    },
    [toClipboard, noteSkipped],
  );

  const cutIds = useCallback(
    async (ids: string[]) => {
      if (!(await toClipboard(ids))) return;
      const text = cutNotice(cutWidgets(board, ids), deps);
      setSelectedIds([]);
      if (text) deps.notice?.(text);
    },
    [board, toClipboard, deps.notice, deps.t, deps.lang],
  );

  /**
   * Paste the clipboard fragment.
   *
   * `at` is a world point for a right-click paste; without one the copy cascades by
   * a small offset, so a paste never lands exactly on the original. Plain text from
   * another application becomes a sticky note, which is what the source product does.
   */
  const pasteSelection = useCallback(
    async (at?: { x: number; y: number }) => {
      // A picture wins over text beside it (§9.2): the clipboard of a screenshot is what
      // the person meant, and a note with no picture is not a substitute for it.
      const images = await readClipboardImages();
      if (images) {
        // An upload is a write: a viewer pasting a screenshot would only get a refusal.
        if (!canEditNow()) return;
        const camera = cameraStore.get();
        const point = at ?? hoveredPoint() ?? { x: camera.x, y: camera.y };
        await startImageUploads(board, images, point, { centred: true });
        return;
      }

      const text = await readClipboard();
      const envelope = text ? decodeEnvelope(text) : null;
      const fragment = envelope?.fragment ?? (text ? decodeFragment(text) : null) ?? clipboardFragment.current;
      if (fragment) {
        const roots = pasteFragment(board, fragment, at ? { at } : {});
        // Our own copies hold no timer; one can still come from a tab of an older build.
        if (fragment.widgets.some((widget) => kindOf(widget.type).single)) {
          deps.notice?.(deps.t(roots.length ? "copy.timerSkipped" : "copy.timerOnly"));
        }
        if (roots.length) {
          setSelectedIds(roots);
          deps.notifyPaste?.({
            count: fragment.widgets.length,
            ...(envelope?.origin ? { origin: envelope.origin } : {}),
          });
        }
        return;
      }

      const value = text?.trim();
      if (!value) return;
      const id = createSticky(board, newId("sticky"), at ?? nextSpot());
      setWidgetText(board, id, value);
      setSelectedIds([id]);
    },
    [board, nextSpot],
  );

  /** Duplicate in place, offset — no system clipboard involved. */
  const duplicateIds = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      const fragment = copyFragment(board, ids);
      if (!fragment) return;
      const roots = pasteFragment(board, fragment, { offset: { x: 32, y: 32 } });
      if (roots.length) setSelectedIds(roots);
      noteSkipped(ids);
    },
    [board, noteSkipped],
  );

  const groupIds = useCallback(
    (ids: string[]) => {
      const groupId = groupWidgets(board, ids);
      if (!groupId) return;
      // Select every member, so the badge and the next drag treat it as one group.
      setSelectedIds(
        [...board.widgets.values()]
          .filter((widget) => widget.groupId === groupId)
          .map((widget) => widget.id),
      );
    },
    [board],
  );

  /**
   * Everything the command list needs, in one object.
   *
   * The commands own the document changes; the app supplies only what they cannot do
   * themselves: the system clipboard, the selection, and opening the editor or the
   * Info card (ADR-050).
   */
  const commandContext = useMemo<CommandContext>(
    () => ({
      board,
      widgets,
      ids: selectedIds,
      copy: (ids) => void copyIds([...ids]),
      cut: (ids) => void cutIds([...ids]),
      paste: () => void pasteSelection(),
      duplicate: (ids) => duplicateIds([...ids]),
      select: setSelectedIds,
      deleteSelection: requestDelete,
      copyLink,
      info: (widget) => {
        const at = menuPoint.current ?? {
          x: Math.max(24, window.innerWidth / 2 - 120),
          y: 140,
        };
        openInfo(widget, at.x, at.y);
      },
      styleClipboard: {
        get: () => styleClipboard.current,
        set: (snapshot) => {
          styleClipboard.current = snapshot;
        },
      },
      actor,
      canManage,
      refuseUnlock,
      tidy: onTidy,
      editText: (id) => {
        setSelectedIds([id]);
        setEditingId(id);
      },
      openProperties: deps.openProperties,
      downloadOriginal: deps.downloadOriginal,
      connect: connectSelection,
      blocked: deps.blocked,
      t: deps.t,
      notice: deps.notice,
    }),
    [
      actor,
      board,
      canManage,
      copyIds,
      copyLink,
      cutIds,
      onTidy,
      duplicateIds,
      openInfo,
      refuseUnlock,
      requestDelete,
      selectedIds,
      setEditingId,
      widgets,
      deps.openProperties,
      deps.downloadOriginal,
      connectSelection,
      deps.blocked,
      deps.t,
      deps.notice,
    ],
  );
  live.current = commandContext;

  /** One note beside another, linked, in one undo step; the caret moves there. */
  const addConnectedNote = useCallback(
    (sourceId: string, direction: NoteDirection, center?: { x: number; y: number }) => {
      const created = createConnectedNote(
        board,
        sourceId,
        direction,
        { note: newId("sticky"), connector: newId("conn") },
        lastConnector.current,
        { ratio: settings.notes.gapRatio, min: settings.notes.minGap },
        center,
      );
      if (!created) return;
      setSelectedIds([created]);
      setEditingId(created);
    },
    [board, settings.notes.gapRatio, settings.notes.minGap],
  );

  const { applyLineBlock, applyLineIndent } = useTextFormatCommands(board, selectedIds);

  const stickyActions = useStickyActions({
    board,
    selectedIds,
    requestDelete,
    connectSelection,
    canConnect: commandRefusal(commandById("connect")!, commandContext) === null,
    openProperties: deps.openProperties,
    openMenu: deps.openObjectMenu,
    applyLineBlock,
    applyLineIndent,
    setEditingId,
  });

  const noteMarks = useCallback(
    (id: string, side: StickySide = "front") => noteMarksOf(board, id, side),
    [board],
  );

  /** Everything the connector bar can do, bound to the selected line. */
  const runSelected = useSelectedCommand(board, selectedIds);
  const connectorActions = useMemo<ConnectorBarActions>(
    () => ({
      setRouting: (routing) => runSelected("line.routing", () => {
        lastConnector.current = { ...lastConnector.current, routing };
        rememberRouting(routing);
        setConnectorRouting(board, selectedIds, routing);
      }),
      setWidth: (strokeWidth) => runSelected("line.width", () => {
        lastConnector.current = { ...lastConnector.current, strokeWidth };
        setConnectorProps(board, selectedIds, { strokeWidth });
      }),
      setDash: (strokeStyle) => runSelected("line.dash", () => {
        lastConnector.current = { ...lastConnector.current, strokeStyle };
        setConnectorProps(board, selectedIds, { strokeStyle });
      }),
      setColor: (strokeColor: string | null) => runSelected("colour", () => {
        lastConnector.current = { ...lastConnector.current, strokeColor: chosenInk(strokeColor) };
        setConnectorProps(board, selectedIds, { strokeColor });
      }),
      setArrow: (arrow) => runSelected("line.ends", () => {
        lastConnector.current = { ...lastConnector.current, arrow };
        setConnectorProps(board, selectedIds, { arrow });
      }),
      swapEnds: () => runSelected("line.ends", () => swapConnectorEnds(board, selectedIds)),
      setFont: (size: number | null) => setNoteFontSize(board, selectedIds, size),
      setInk: (color: string | null) => setTextColor(board, selectedIds, color),
      applyPreset: (preset: LinePreset) => {
        // New lines inherit what was just applied, like every other control on this bar.
        lastConnector.current = {
          ...lastConnector.current,
          strokeColor: preset.color,
          strokeStyle: preset.dash,
          strokeWidth: preset.width,
          arrow: preset.arrow,
        };
        // One `transact` inside `setConnectorProps` for colour, width, dash and the head:
        // one chip, one undo step (ADR-120).
        setConnectorProps(board, selectedIds, { ...linePresetStyle(preset), arrow: preset.arrow });
      },
      remove: () => requestDelete(selectedIds),
      openMenu: deps.openObjectMenu,
    }),
    [board, deps.openObjectMenu, runSelected, selectedIds],
  );

  /**
   * The selection before "one type" narrowed it, so "All" brings the rest back.
   *
   * It is ignored when the current selection is no longer part of it: clicking another
   * object must not resurrect a selection the person has already left.
   */
  const narrowedFrom = useRef<string[] | null>(null);
  const selectType = useCallback(
    (type: string | null) => {
      const previous = narrowedFrom.current;
      const base =
        previous && selectedIds.every((id) => previous.includes(id)) ? previous : selectedIds;
      if (!type) {
        narrowedFrom.current = null;
        if (base !== selectedIds) setSelectedIds([...base]);
        return;
      }
      narrowedFrom.current = base;
      setSelectedIds(base.filter((id) => widgets.find((widget) => widget.id === id)?.type === type));
    },
    [selectedIds, setSelectedIds, widgets],
  );

  /**
   * Everything the multi-selection bar can do, bound to the current selection.
   *
   * Grouping asks the command registry whether it applies, so the bar cannot disagree
   * with the context menu and ⌘G about what a group is; it runs the same document call.
   * The shared colour is one document call too, so one click is one undo step (ADR-120).
   */
  const arrangeActions = useMemo<ArrangeBarActions>(
    () => ({
      align: (edge) => runSelected("selection.align", () => alignSelection(edge)),
      distribute: (axis) => runSelected("selection.distribute", () => distributeSelection(axis)),
      group: () => runSelected("group", () => groupIds([...selectedIds])),
      ungroup: () => runSelected("ungroup", () => ungroupWidgets(board, [...selectedIds])),
      remove: () => requestDelete(selectedIds),
      tidy: () => runSelected("tidy", () => onTidy(selectedIds)),
      canGroup: isGroupable(commandContext),
      canUngroup: selectionHasGroup(commandContext),
      selectType: (type) => runSelected("selection.types", () => selectType(type)),
      setShapeKind: (kind: ShapeKind) => runSelected("shape.kind", () => setShapeKind(board, selectedIds, kind)),
      openMenu: deps.openObjectMenu,
      setColour: (color) => runSelected("colour", () => {
        const allConnectors =
          selectedIds.length > 0 &&
          selectedIds.every(
            (id) => widgets.find((widget) => widget.id === id)?.type === "connector",
          );
        if (allConnectors) setConnectorProps(board, selectedIds, { strokeColor: color });
        else setFillColor(board, selectedIds, color);
      }),
    }),
    [
      alignSelection,
      board,
      commandContext,
      distributeSelection,
      groupIds,
      onTidy,
      requestDelete,
      runSelected,
      selectType,
      selectedIds,
      widgets,
      deps.openObjectMenu,
    ],
  );

  /**
   * Keys 1–7 paint the main colour of the selection without opening the window (ADR-127).
   *
   * The main colour is the one the bar's sample shows: fill for notes, shapes and a
   * multi-selection, the line for connectors, the ink for free text, a card's own colour. A fill keeps its row
   * (100 or 300) and a line, border or text is always 600. A selection with no common role
   * does nothing rather than recolouring half of it.
   */
  const applyTone = useCallback(
    (toneIndex: number) => {
      const selected = selectedIds
        .map((id) => widgets.find((widget) => widget.id === id))
        .filter((widget): widget is Widget => Boolean(widget));
      if (!selected.length) return;
      if (selected.every((widget) => widget.type === "connector")) {
        const hex = toneColor(toneIndex, mainLevel("line", selected[0]!.style?.strokeColor));
        if (hex) runSelected("colour", () => setConnectorProps(board, selectedIds, { strokeColor: hex }), "key");
        return;
      }
      if (selected.every((widget) => widget.type === "text")) {
        const hex = toneColor(toneIndex, mainLevel("text", selected[0]!.style?.color));
        if (hex) runSelected("text.colour", () => setTextColor(board, selectedIds, hex), "key");
        return;
      }
      if (selected.every((widget) => widget.type === "card")) {
        runSelected("colour", () => paintCards(board, selected, toneIndex, kanbanStates), "key");
        return;
      }
      if (!selected.every((widget) => widget.type === "sticky_note" || widget.type === "shape")) {
        return;
      }
      // Every fill decides the row: one row for all when they agree, 100 when they do not
      // (ADR-129), so a key never splits the selection across two rows.
      const fills = selected.map((widget) =>
        widget.type === "sticky_note"
          ? stickyFill(widget.style?.fillColor)
          : (widget.style?.fillColor ?? DEFAULT_FILL),
      );
      const hex = toneColor(toneIndex, sharedFillLevel(fills));
      if (hex) runSelected("colour", () => setFillColor(board, selectedIds, hex), "key");
    },
    [board, kanbanStates, runSelected, selectedIds, widgets],
  );

  return {
    textOf,
    deltaOf,
    onSetText,
    moveMany,
    moveToCell,
    alignSelection,
    distributeSelection,
    patchConnector,
    selectionLocked,
    resizeSelection,
    rotateSelection,
    onMoveCard,
    onAddCard,
    onAddColumn,
    nextSpot,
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
    cutIds,
    pasteSelection,
    duplicateIds,
    groupIds,
    commandContext,
    addConnectedNote,
    stickyActions,
    applyLineBlock,
    noteMarks,
    connectorActions,
    arrangeActions,
    applyTone,
    onAddWaypoint: (id: string, x: number, y: number, index?: number) =>
      Boolean(addConnectorWaypoint(board, id, x, y, undefined, index)),
    onMoveWaypoint: (id: string, waypointId: string, x: number, y: number) =>
      moveConnectorWaypoint(board, id, waypointId, x, y),
    onDeleteWaypoint: (id: string, waypointId: string) =>
      deleteConnectorWaypoint(board, id, waypointId),
    onReattachEnd: (
      id: string,
      end: "start" | "end",
      item: string,
      side?: ConnectorSide,
    ) => reattachConnectorEnd(board, id, end, item, side),
  };
}
