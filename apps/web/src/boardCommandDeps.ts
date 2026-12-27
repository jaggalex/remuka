import type { MutableRefObject } from "react";
import type { BoardDocument, BoardFragment, ConnectorOptions, StyleSnapshot } from "@remo/doc";
import type { KanbanState, Widget } from "@remo/model";
import type { TranslationKey } from "./i18n";
import type { BoardSettings } from "./settings";

/**
 * What `useBoardCommands` needs from the app (ADR-060): the board, the selection, the
 * state the app owns (dialogs, the panel, the menu) and the words. A separate module so
 * the hook's file holds the commands, not the list of their inputs.
 */
export interface BoardCommandDeps {
  board: BoardDocument;
  widgets: Widget[];
  selectedIds: string[];
  /** Kanban matrices, so a card can be created into a real cell from the rail. */
  kanbanStates: Record<string, KanbanState>;
  settings: BoardSettings;
  /** This tab's last copied fragment, for paste on plain HTTP. */
  clipboardFragment: MutableRefObject<BoardFragment | null>;
  /** The last line style the person used; new lines inherit it. */
  lastConnector: MutableRefObject<ConnectorOptions>;
  /** Copy style / paste style. */
  styleClipboard: MutableRefObject<StyleSnapshot | null>;
  setSelectedIds: (ids: string[]) => void;
  setEditingId: (id: string | null) => void;
  /** Opens the Info card; the app owns that state. */
  openInfo: (widget: Widget, x: number, y: number) => void;
  /** Ask before a delete that may take connectors with it. */
  requestDelete: (ids: readonly string[]) => void;
  /** Where the last context menu was opened, so Info can be anchored there. */
  menuPoint: MutableRefObject<{ x: number; y: number } | null>;
  /** Copy a board deep link to one object (ADR-103); the app owns the URL. */
  copyLink: (id: string) => void;
  /** The signed-in person, for the author lock (ADR-107). */
  actor: { id: string | null; name: string };
  /** `board.manage` on this board: the escape hatch for somebody else's lock. */
  canManage: boolean;
  /** Show why a lock could not be released; the app owns the notice. */
  refuseUnlock: (authorName: string) => void;
  /** Open the tidy dialog; the app owns the dialog, the preview and the plan. */
  onTidy: (ids: readonly string[]) => void;
  /** Words a new section needs (its title, the table's placeholder axes). */
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  lang: "en" | "ru";
  /** Open the one side panel on the selection's properties (T8). */
  openProperties: () => void;
  /** `⋯` on a bar: the selection's menu beside the button (ADR-321). */
  openObjectMenu: (anchor: HTMLElement) => void;
  /** Download an image's original file; only offered with `board.export` (ADR-275). */
  downloadOriginal?: (fileId: string) => void;
  /** Why this person cannot write now; absent when they can (ADR-367). */
  blocked?: TranslationKey;
  /** A short notice after a command, or null to take the last one down; the app owns where it shows. */
  notice?: (text: string | null) => void;
  /** A paste that came from a saved version says so, with its Undo (ADR-333). */
  notifyPaste?: (info: {
    count: number;
    origin?: { versionId: string; versionName: string; roomTitle: string };
  }) => void;
}
