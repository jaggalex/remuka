import { replayOutside } from "./outsideHistory";
import { useEffect, useRef } from "react";
import type { BoardDocument } from "@remo/doc";
import { rigidWaypoints, type Widget } from "@remo/model";
import {
  clearTableCellSelection,
  setTableCellSelection,
  tableCellSelection,
} from "./tableCellSelection";
import { isEditable } from "./BoardCanvas";
import { copyRefusal, lockLine, selectedWidgets } from "./commandRefusal";
import { isLayerCommand } from "./commandsLayers";
import { commandForShortcut, commandRefusal, commandsOnKey, shortcutRefusal, runCommand, runCommandAction, type CommandContext } from "./commands";
import { openCommandSearch } from "./commandSearchStore";
import { clearPeek, currentPeek, togglePeek } from "./peekStore";
import type { RailTool } from "./ToolRail";
import { openImageViewer } from "./imageViewer";
import type { BarBlock } from "./textFormatBar";

/**
 * Keyboard: undo/redo, clipboard, groups, delete, escape. Mirrors the source product's
 * keys, and the same shortcuts the command registry already describes.
 *
 * One listener for the whole board. It is the third surface of the command list —
 * alongside the menu and the panel — so a key cannot do something the registry does not
 * know about (ADR-050).
 */
/** Surfaces that take the keyboard from the room while they are open, wherever the focus is. */
const BLOCKING_SURFACES = '[aria-modal="true"], [role="alertdialog"], [role="menu"], .rm-popover';

export function useBoardKeyboard({
  board,
  writeBlocked,
  editingId,
  selectedIds,
  widgets,
  focusedWaypoint,
  setFocusedWaypoint,
  onDeleteWaypoint,
  onMoveWaypoint,
  commandContext,
  addConnectedNote,
  setEditingId,
  setSelectedIds,
  forceRender,
  pasteSelection,
  onTool,
  onDeck,
  toolArmed,
  onCancelTool,
  onTone,
  onLineBlock,
  onAgentUndo,
  onHome,
}: {
  board: BoardDocument;
  writeBlocked: boolean;
  editingId: string | null;
  selectedIds: string[];
  widgets: Widget[];
  focusedWaypoint: { connectorId: string; waypointId: string } | null;
  setFocusedWaypoint: (point: { connectorId: string; waypointId: string } | null) => void;
  onDeleteWaypoint: (connectorId: string, waypointId: string) => void;
  onMoveWaypoint: (connectorId: string, waypointId: string, x: number, y: number) => void;
  commandContext: CommandContext;
  addConnectedNote: (id: string, side: "left" | "right") => void;
  setEditingId: (id: string | null) => void;
  setSelectedIds: (ids: string[]) => void;
  forceRender: (update: (n: number) => number) => void;
  /** Only a dependency: a stale command context must not keep the old listener. */
  pasteSelection: unknown;
  /** Creation from the rail; one function shared by clicks and keys (ADR-119). */
  onTool?: (tool: RailTool, code?: string) => void;
  /** Toggle the deck panel with P (ADR-337 amendment). */
  onDeck?: () => void;
  /** The armed shape tool, if any: Escape cancels it before it clears the selection. */
  toolArmed?: boolean;
  onCancelTool?: () => void;
  /** Keys 1–7 paint the main colour of the selection (ADR-127). */
  onTone?: (toneIndex: number) => void;
  /**
   * ⌘⇧7/8/9 and ⌘⌥1/2 give every line of the selection a block format (ADR-252 §8).
   * The editor owns these keys while it is open; here they apply to the object.
   */
  onLineBlock?: (block: BarBlock) => void;
  /**
   * Undo the latest agent draft when it is the most recent action (ADR-189).
   * Returns true when it consumed the keystroke.
   */
  onAgentUndo?: () => boolean;
  onHome: () => void;
}) {
  const homeChordUntil = useRef(0);
useEffect(() => {
  const onKeyDown = (event: KeyboardEvent) => {
    const waitingForRoomKey = performance.now() < homeChordUntil.current;
    homeChordUntil.current = 0;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    ) {
      return;
    }

    // Native controls own activation even when a canvas object stays selected.
    if (!event.altKey && (event.key === "Enter" || event.key === " ") &&
      target?.closest("button, a[href], summary, [role=button]")) return;

    // A modal, an open menu or a popover owns the keyboard: a size popover must not let
    // Delete reach the section behind it, and arrows in a menu must not move a cell.
    // A side panel (Run, the agent's plan, a hint card, the cookie notice) is not modal:
    // it owns the keys only while the focus is inside it, so the room keeps its shortcuts
    // whenever the person is back on the canvas.
    if (target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    if (document.querySelector(BLOCKING_SURFACES)) return;

    // A Tab from the canvas belongs to board navigation. Keep the browser's
    // native tab order when a toolbar control, link or other UI element has focus.
    if (event.key === "Tab" && !editingId) {
      if (!target?.closest("canvas.layer.overlay")) return;
      event.preventDefault();
    }

    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (!editingId && !mod && !event.altKey && !event.shiftKey && !event.repeat) {
      if (waitingForRoomKey && (key === "r" || event.code === "KeyR")) {
        event.preventDefault();
        onHome();
        return;
      }
      if (key === "g" || event.code === "KeyG") {
        homeChordUntil.current = performance.now() + 1200;
        return;
      }
    }

    // A selected cell owns the arrows and Escape (ADR-204). This is transient UI state,
    // so it works in a read-only room too: looking at a cell is not editing it.
    const cell = tableCellSelection();
    if (cell) {
      const frame = widgets.find((widget) => widget.id === cell.frameId);
      const layout = frame?.layout?.kind === "table" ? frame.layout : null;
      if (layout) {
        if (event.key === "Escape") {
          event.preventDefault();
          clearTableCellSelection();
          return;
        }
        const rowIndex = layout.rows.findIndex((axis) => axis.id === cell.focus.rowId);
        const columnIndex = layout.columns.findIndex(
          (axis) => axis.id === cell.focus.columnId,
        );
        const step =
          event.key === "ArrowLeft"
            ? [0, -1]
            : event.key === "ArrowRight"
              ? [0, 1]
              : event.key === "ArrowUp"
                ? [-1, 0]
                : event.key === "ArrowDown"
                  ? [1, 0]
                  : null;
        if (step && rowIndex >= 0 && columnIndex >= 0) {
          const row = Math.max(0, Math.min(layout.rows.length - 1, rowIndex + step[0]!));
          const column = Math.max(
            0,
            Math.min(layout.columns.length - 1, columnIndex + step[1]!),
          );
          event.preventDefault();
          const next = {
            rowId: layout.rows[row]!.id,
            columnId: layout.columns[column]!.id,
          };
          setTableCellSelection({
            frameId: cell.frameId,
            anchor: event.shiftKey ? cell.anchor : next,
            focus: next,
          });
          return;
        }
      }
    }

    // Enter on a selected picture opens the viewer, and a reader may look: this answer
    // sits before the write gate for the same reason the double click does (§9.7).
    if (event.key === "Enter" && !event.altKey && !editingId && selectedIds.length === 1) {
      const only = widgets.find((widget) => widget.id === selectedIds[0]);
      if (only?.type === "image") {
        event.preventDefault();
        runCommandAction("image.open", commandContext, "key", () => openImageViewer(only.id));
        return;
      }
    }

    // Space peeks at one sticker's other side for this person only (ADR-325). It is a
    // read, so it sits before the write gate and works in a read-only room.
    if (
      !mod &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat &&
      event.key === " " &&
      !editingId
    ) {
      if (togglePeek(widgets, selectedIds)) {
        event.preventDefault();
        return;
      }
    }

    if (mod && key === "z" && replayOutside(board, event.shiftKey)) {
      event.preventDefault();
      return;
    }

    const command = commandForShortcut(event, commandContext);
    /** Say why a wholly locked selection does not take this key; false when it is not one. */
    const explainLock = (): boolean => {
      const line = commandContext.t && lockLine(selectedWidgets(commandContext), commandContext, commandContext.t);
      if (line) commandContext.notice?.(line);
      return Boolean(line);
    };

    // ⌘X and ⌘D where nothing may be changed answer with that, not with silence: a person
    // who just heard why ⌘C did not take a line would read the same reason here (ADR-373).
    const refused = commandContext.blocked;
    if (refused && mod && (key === "x" || key === "d") && selectedIds.length && shortcutRefusal(event, commandContext) === refused) {
      event.preventDefault();
      if (!event.repeat && commandContext.t) commandContext.notice?.(commandContext.t(refused));
      return;
    }

    // An offline overflow or a revoked write permission stops every mutating
    // shortcut; properties, copy, the board palette and Escape still work.
    if (
      writeBlocked &&
      !(mod && key === "c") &&
      !(mod && key === "k") &&
      command?.id !== "properties" &&
      event.key !== "Escape"
    ) {
      return;
    }

    if (mod && key === "z") {
      event.preventDefault();
      if (event.shiftKey) board.redoOnce();
      else if (!(onAgentUndo?.() ?? false)) board.undoOnce();
      forceRender((n) => n + 1);
      return;
    }

    // The canvas half of the block shortcuts (ADR-252 §5.3, §8): with no caret in a note
    // there are no selected lines, so every line of every selected object changes.
    if (onLineBlock && !editingId && selectedIds.length > 0 && mod) {
      const block = event.altKey
        ? !event.shiftKey
          ? ({ Digit1: "h1", Digit2: "h2" } as Record<string, BarBlock>)[event.code]
          : undefined
        : event.shiftKey
          ? ({ Digit7: "ordered", Digit8: "bullet", Digit9: "check" } as Record<string, BarBlock>)[
              event.code
            ]
          : undefined;
      if (block) {
        event.preventDefault();
        if (explainLock()) return;
        const id = block === "check" ? "text.checklist" : block === "bullet" ? "text.bullet" : "text.block";
        runCommandAction(id, commandContext, "key", () => onLineBlock(block));
        return;
      }
    }

    if (!editingId && selectedIds.length === 1) {
      const only = widgets.find((widget) => widget.id === selectedIds[0]);
      if (only?.type === "connector") {
        const points = rigidWaypoints(only);
        if (event.key === "Tab") {
          if (!points.length) return;
          event.preventDefault();
          const current = focusedWaypoint?.connectorId === only.id
            ? points.findIndex((point) => point.id === focusedWaypoint.waypointId)
            : -1;
          const next = event.shiftKey
            ? current <= 0 ? points.length - 1 : current - 1
            : (current + 1) % points.length;
          setFocusedWaypoint({ connectorId: only.id, waypointId: points[next]!.id });
          return;
        }
        if (focusedWaypoint?.connectorId === only.id) {
          const point = points.find((candidate) => candidate.id === focusedWaypoint.waypointId);
          if (point) {
            if (event.key === "Escape") {
              event.preventDefault();
              setFocusedWaypoint(null);
              return;
            }
            if (event.key === "Delete" || event.key === "Backspace") {
              event.preventDefault();
              onDeleteWaypoint(only.id, point.id);
              setFocusedWaypoint(null);
              return;
            }
            const step = event.shiftKey ? 10 : 1;
            const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
            const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
            if (dx || dy) {
              event.preventDefault();
              onMoveWaypoint(only.id, point.id, point.x + dx, point.y + dy);
              return;
            }
          }
        }
      }
    }

    if (command && (!writeBlocked || command.id === "properties" || command.id === "copy")) {
      event.preventDefault();
      if (!event.repeat || command.id !== "delete") runCommand(command, commandContext, "key");
      return;
    }

    // The key has a command, and a lock stops it: say so instead of doing nothing, or
    // of asking to delete nothing (ADR-367).
    if (!command && shortcutRefusal(event, commandContext) === "search.locked") {
      event.preventDefault();
      if (!event.repeat) explainLock();
      return;
    }

    // ⌘C, ⌘X and ⌘D on a lone line or on the timer: the clipboard keeps what it had, and
    // the person hears why (ADR-373).
    const uncopied = copyRefusal(commandContext);
    if (!command && uncopied && shortcutRefusal(event, commandContext) === uncopied) {
      event.preventDefault();
      if (!event.repeat && commandContext.t) commandContext.notice?.(commandContext.t(uncopied));
      return;
    }

    // ⌘[ is also «Back» in a browser: with a selection the key stays in the room. A step with
    // nothing to pass says so; cards have no layers, and the key says nothing (ADR-378).
    const layerCommand = selectedIds.length ? commandsOnKey(event).find(({ id }) => isLayerCommand(id)) : undefined;
    if (layerCommand) {
      event.preventDefault();
      const reason = commandRefusal(layerCommand, commandContext);
      const offered = layerCommand.visible?.(commandContext) ?? true;
      if (!event.repeat && offered && reason && commandContext.t) commandContext.notice?.(commandContext.t(reason));
      return;
    }

    if (mod && key === "k") {
      // The command search (ADR-266 §1.2). Fields and the canvas editor returned above,
      // so ⌘K keeps its meaning there: a link window in the text editor.
      event.preventDefault();
      openCommandSearch();
      return;
    }

    // The colour keys (ADR-127). A digit is a colour, not a tool: it paints the main role
    // of the selection and says so under the grid. Input fields returned above, a modal or
    // an open menu owns the keyboard, and a held digit does not repaint the board.
    if (
      onTone &&
      !mod &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat &&
      /^[1-7]$/.test(event.key)
    ) {
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      event.preventDefault();
      if (explainLock()) return;
      onTone(Number(event.key) - 1);
      return;
    }

    if (event.key === "Escape") {
      // A personal peek closes first; the selection survives it (ADR-325).
      if (currentPeek()) {
        event.preventDefault();
        clearPeek();
        return;
      }
      // An armed tool is a mode; Escape leaves the mode before it drops the selection.
      if (toolArmed) {
        event.preventDefault();
        onCancelTool?.();
        return;
      }
      setEditingId(null);
      setSelectedIds([]);
      return;
    }

    if (event.key === "Tab" && !editingId && selectedIds.length === 1) {
      const only = widgets.find((w) => w.id === selectedIds[0]);
      if (only && (only.type === "sticky_note" || only.type === "text")) {
        event.preventDefault();
        runCommandAction("connect", commandContext, "key", () => addConnectedNote(only.id, event.shiftKey ? "left" : "right"));
      }
      return;
    }

    if (event.key === "Enter" && !editingId && selectedIds.length === 1) {
      const target = widgets.find((w) => w.id === selectedIds[0]);
      if (target && isEditable(target)) {
        event.preventDefault();
        runCommandAction("editText", commandContext, "key", () => setEditingId(target.id));
      } else if (target && explainLock()) event.preventDefault();
      return;
    }

    // P is the deck toggle, not a creation tool: it opens and closes the panel.
    if (
      onDeck &&
      !mod &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat &&
      (key === "p" || event.code === "KeyP") &&
      !document.querySelector('[aria-modal="true"], [role="menu"]')
    ) {
      event.preventDefault();
      onDeck();
      return;
    }

    // A tap takes the usual tool action. N/R/T also accept pointer placements while held.
    if (onTool && !mod && !event.altKey && !event.repeat) {
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      if (event.shiftKey) {
        if (key === "n") {
          event.preventDefault();
          onTool("sticky-stack");
        }
        return;
      }
      const tools: Record<string, RailTool> = {
        v: "select",
        n: "sticky",
        t: "text",
        i: "image",
        r: "rectangle",
        o: "ellipse",
        l: "connector",
        f: "frame",
        c: "card",
      };
      const placementKeys: Record<string, RailTool> = { KeyN: "sticky", KeyR: "rectangle", KeyT: "text" };
      const tool = tools[key] ?? placementKeys[event.code];
      if (tool) {
        event.preventDefault();
        onTool(tool, event.code);
      }
    }
  };
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}, [
  addConnectedNote,
  toolArmed,
  board,
  commandContext,
  editingId,
  focusedWaypoint,
  onCancelTool,
  onDeleteWaypoint,
  onMoveWaypoint,
  onTool,
  onDeck,
  onTone,
  onLineBlock,
  onAgentUndo,
  onHome,
  pasteSelection,
  selectedIds,
  widgets,
  writeBlocked,
]);
}
