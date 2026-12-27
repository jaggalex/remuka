import {
  applyStyleSnapshot,
  clearContent,
  deleteWidgets,
  fitImageToNaturalSize,
  groupWidgets,
  hasTransferableStyle,
  reorderWidgets,
  rotateWidgets,
  setConnectorProps,
  setFillColor,
  setElevation,
  setLocked,
  setWidgetRotation,
  styleSnapshotOf,
  takesStyle,
  ungroupWidgets,
} from "@remo/doc";
import {
  canConnect,
  canElevate,
  canUnlock,
  ELEVATIONS,
  elevationOf,
  FILL_LEVELS,
  isRotatable,
  kindOf,
  lockAuthorName,
  type ColorLevel,
  type Widget,
} from "@remo/model";
import type { Command, CommandContext, CommandGrid, MenuSubject } from "./commands";
import { paletteChoices } from "./commands";
import { commonColour } from "./floatingTargets";
import { allLocked, copyRefusal, foreignLock, selectedWidgets } from "./commandRefusal";
import { isEditable } from "./editable";
import type { TranslationKey } from "./i18n";
import { openSectionLayout } from "./sectionLayoutStore";
import { setSectionView } from "./sectionView";
import { SELECTION_COMMANDS } from "./commandsSelection";
import { TEXT_STYLE_COMMANDS } from "./commandsTextStyle";

/**
 * The object half of the command registry (ADR-050).
 *
 * One list, split out of `commands.ts` only because of the size ratchet: the types, the
 * grouping, the menu builder and every consumer stay in `commands.ts`, which re-exports
 * this list. The palette surface and the RU/EN synonyms are fields of the same
 * descriptor the menu reads, so the search cannot drift from the menu (ADR-266 §1.2).
 */

/** The colour grid a menu row opens, built from the one model table. */
function paletteGrid(
  levels: readonly ColorLevel[],
  current: string,
  pick: (value: string) => void,
): CommandGrid {
  return { title: "menu.colour", choices: paletteChoices(levels), current, pick };
}

/* ------------------------------------------------------------- predicates --- */

export const hasSelection = (ctx: CommandContext): boolean => ctx.ids.length > 0;

export const singleSelected = (ctx: CommandContext): boolean => ctx.ids.length === 1;

/** Something in the selection can go to the clipboard (ADR-373). */
const canCopy = (ctx: CommandContext): boolean => hasSelection(ctx) && copyRefusal(ctx) === null;

/** Every selected object that is not already inside a selected container. */
function groupRoots(ctx: CommandContext): Widget[] {
  const selected = new Set(ctx.ids);
  return ctx.ids
    .map((id) => ctx.widgets.find((widget) => widget.id === id))
    .filter((widget): widget is Widget => Boolean(widget))
    .filter((widget) => {
      if (!kindOf(widget.type).groupable) return false;
      return !widget.parentId || !selected.has(widget.parentId);
    });
}

/** Two or more roots can become one group (ADR-022). */
export function isGroupable(ctx: CommandContext): boolean {
  return groupRoots(ctx).length >= 2;
}

/** Something in the selection already belongs to a group. */
export function selectionHasGroup(ctx: CommandContext): boolean {
  return ctx.widgets.some((widget) => ctx.ids.includes(widget.id) && Boolean(widget.groupId));
}

/** At least one selected object is a kind whose angle means something (ADR-271). */
function hasRotatable(ctx: CommandContext): boolean {
  return selectedWidgets(ctx).some((widget) => isRotatable(widget) && !widget.locked);
}

/** At least one selected object is actually turned, so a reset would do something. */
function hasTurned(ctx: CommandContext): boolean {
  return selectedWidgets(ctx).some((widget) => isRotatable(widget) && !widget.locked && (widget.rotation ?? 0) !== 0);
}

/* ------------------------------------------------------------ applicability --- */

/** A command for selected objects that fit a shape of selection (ADR-322 §2). */
function objectsWhere(test: (widgets: readonly Widget[]) => boolean) {
  return (subject: MenuSubject) => subject.kind === "objects" && subject.widgets.length > 0 && test(subject.widgets);
}

/** A section shown as a table (ADR-207): the table's own view, not the free section. */
function isTableView(widget: Widget): boolean {
  return widget.type === "frame" && widget.layout?.kind === "table" && widget.layout.active !== false;
}

/** A command of the empty canvas: it acts on the room or on a point, not on a selection. */
const onCanvas = (subject: MenuSubject) => subject.kind === "canvas";

const SHADOW_LABELS = {
  none: "inspector.elevation.none",
  raised: "inspector.elevation.raised",
  cardboard: "inspector.elevation.cardboard",
  floating: "inspector.elevation.floating",
} satisfies Record<"none" | (typeof ELEVATIONS)[number], TranslationKey>;

const SHADOW_CHOICES = (["none", ...ELEVATIONS] as const).map((value) => ({
  value,
  label: SHADOW_LABELS[value],
}));

/* --------------------------------------------------------------- commands --- */

export const COMMANDS: readonly Command[] = [
  {
    id: "editText",
    needs: "unlocked",
    applies: objectsWhere((w) => w.length === 1 && kindOf(w[0]!.type).editable),
    label: () => "inspector.editText",
    menuTitle: "menu.editText",
    group: "main",
    synonyms: {
      ru: ["править текст", "редактировать", "изменить текст", "писать"],
      en: ["edit text", "edit", "write", "change text"],
    },
    icon: "pencil",
    surfaces: ["menu", "panel", "palette"],
    enabled: (ctx) => singleSelected(ctx) && selectedWidgets(ctx).some(isEditable),
    unavailable: "search.notEditable",
    run: (ctx) => {
      const id = ctx.ids[0];
      if (id) ctx.editText?.(id);
    },
  },
  {
    id: "colour",
    needs: "unlocked",
    applies: objectsWhere((w) => commonColour(w) != null),
    label: () => "menu.colour",
    group: "main",
    synonyms: { ru: ["цвет", "заливка", "палитра"], en: ["colour", "color", "fill", "palette"] },
    icon: "palette",
    menuTitle: "menu.colour",
    surfaces: ["menu"],
    enabled: (ctx) => commonColour(selectedWidgets(ctx).filter((widget) => !widget.locked)) != null,
    unavailable: "search.needSelection",
    grid: (ctx) => {
      const selected = selectedWidgets(ctx).filter((widget) => !widget.locked);
      const common = commonColour(selected);
      if (!common) return null;
      const current = common.mixed ? "" : common.value.toLowerCase();
      // The same rows the colour window draws for this role: fills take 100 and 300,
      // a line takes 600 (ADR-127). A second palette here would be a second truth.
      if (common.role === "fill") {
        return paletteGrid(FILL_LEVELS, current, (value) =>
          setFillColor(ctx.board, ctx.ids, value),
        );
      }
      return paletteGrid([600], current, (value) =>
        setConnectorProps(ctx.board, ctx.ids, { strokeColor: value }),
      );
    },
  },
  {
    // «Тень» everywhere (ADR-322 §1): the one name for the lift of a shape, a frame or a
    // kanban (ADR-245). A value command: its levels are the submenu and the search rows.
    id: "shadow",
    needs: "unlocked",
    applies: objectsWhere((w) => w.every(canElevate)),
    kind: "value",
    label: () => "inspector.elevation",
    menuTitle: "inspector.elevation",
    group: "main",
    synonyms: {
      ru: ["тень", "подъём", "приподнять", "картон", "парит", "объём"],
      en: ["shadow", "lift", "elevation", "raise", "cardboard", "floating"],
    },
    icon: "layer-up",
    surfaces: ["menu", "palette", "panel"],
    enabled: (ctx) => {
      const selected = selectedWidgets(ctx);
      return selected.length > 0 && selected.every(canElevate) && !selected.every((widget) => widget.locked);
    },
    unavailable: "search.noShadow",
    grid: (ctx) => {
      const selected = selectedWidgets(ctx);
      if (selected.length === 0 || !selected.every(canElevate)) return null;
      // A mixed selection checks nothing; a choice sets one level for all (ADR-245).
      const levels = new Set(selected.map((widget) => elevationOf(widget) ?? "none"));
      return {
        title: "inspector.elevation",
        layout: "list",
        choices: SHADOW_CHOICES,
        current: levels.size === 1 ? [...levels][0]! : "",
        pick: (value) => {
          const level = ELEVATIONS.find((entry) => entry === value);
          if (level || value === "none") setElevation(ctx.board, ctx.ids, level ?? null);
        },
      };
    },
  },
  {
    id: "copy",
    needs: "read",
    label: () => "menu.copy",
    group: "clipboard",
    synonyms: { ru: ["копировать", "скопировать", "копия"], en: ["copy"] },
    icon: "copy",
    shortcut: { key: "c", mod: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: canCopy,
    unavailable: (ctx) => copyRefusal(ctx) ?? "search.needSelection",
    run: (ctx) => ctx.copy(ctx.ids),
  },
  {
    id: "paste",
    applies: onCanvas,
    label: () => "menu.paste",
    group: "clipboard",
    synonyms: { ru: ["вставить", "вставка"], en: ["paste"] },
    icon: "plus",
    shortcut: { key: "v", mod: true, always: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: () => true,
    run: (ctx) => ctx.paste(),
  },
  {
    id: "cut",
    needs: "unlocked",
    label: () => "menu.cut",
    group: "clipboard",
    synonyms: { ru: ["вырезать", "вырезание"], en: ["cut"] },
    icon: "cut",
    shortcut: { key: "x", mod: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: canCopy,
    unavailable: (ctx) => copyRefusal(ctx) ?? "search.needSelection",
    run: (ctx) => ctx.cut(ctx.ids),
  },
  {
    id: "duplicate",
    label: () => "menu.duplicate",
    group: "clipboard",
    synonyms: { ru: ["дублировать", "копия", "размножить"], en: ["duplicate", "copy"] },
    icon: "duplicate",
    shortcut: { key: "d", mod: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: canCopy,
    unavailable: (ctx) => copyRefusal(ctx) ?? "search.needSelection",
    run: (ctx) => ctx.duplicate(ctx.ids),
  },
  {
    id: "copyLink",
    needs: "read",
    applies: objectsWhere((w) => w.length === 1),
    label: () => "menu.copyLink",
    group: "clipboard",
    synonyms: { ru: ["ссылка", "скопировать ссылку", "объект"], en: ["link", "copy link"] },
    icon: "link",
    surfaces: ["menu", "panel", "palette"],
    enabled: (ctx) => singleSelected(ctx) && Boolean(ctx.copyLink),
    unavailable: "search.oneObject",
    run: (ctx) => {
      const id = ctx.ids[0];
      if (id) ctx.copyLink?.(id);
    },
  },
  {
    id: "copyStyle",
    needs: "read",
    applies: objectsWhere((w) => w.some(hasTransferableStyle)),
    label: () => "menu.copyStyle",
    group: "clipboard",
    synonyms: { ru: ["стиль", "скопировать вид", "оформление"], en: ["style", "copy style", "look"] },
    icon: "palette",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => selectedWidgets(ctx).some(hasTransferableStyle),
    unavailable: (ctx) => (hasSelection(ctx) ? "search.noStyle" : "search.needSelection"),
    run: (ctx) => {
      const source = selectedWidgets(ctx).find(hasTransferableStyle);
      if (!source) return;
      const snapshot = styleSnapshotOf(ctx.board, source.id);
      if (snapshot) ctx.styleClipboard.set(snapshot);
    },
  },
  {
    id: "pasteStyle",
    needs: "unlocked",
    applies: objectsWhere((w) => w.some(hasTransferableStyle)),
    label: () => "menu.pasteStyle",
    group: "clipboard",
    synonyms: { ru: ["стиль", "вставить вид", "оформление"], en: ["style", "paste style", "look"] },
    icon: "palette",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => {
      const snapshot = ctx.styleClipboard.get();
      return snapshot != null && selectedWidgets(ctx).some((widget) => takesStyle(widget, snapshot));
    },
    unavailable: (ctx) => {
      if (!hasSelection(ctx)) return "search.needSelection";
      if (!selectedWidgets(ctx).some(hasTransferableStyle)) return "search.noPasteStyle";
      return "search.copyStyleFirst";
    },
    run: (ctx) => {
      const snapshot = ctx.styleClipboard.get();
      // Locked objects refuse the change inside the document command (ADR-040).
      if (snapshot) applyStyleSnapshot(ctx.board, ctx.ids, snapshot);
    },
  },
  {
    id: "clearContent",
    needs: "unlocked",
    applies: objectsWhere((w) => w.some((widget) => kindOf(widget.type).editable)),
    label: () => "menu.clearContent",
    group: "main",
    synonyms: { ru: ["очистить", "содержимое", "текст"], en: ["clear", "content", "text"] },
    icon: "clear-format",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => selectedWidgets(ctx).some((widget) => kindOf(widget.type).editable),
    unavailable: (ctx) => (hasSelection(ctx) ? "search.notEditable" : "search.needSelection"),
    run: (ctx) => clearContent(ctx.board, ctx.ids),
  },
  {
    id: "rotate90",
    needs: "unlocked",
    applies: objectsWhere((w) => w.some(isRotatable)),
    label: () => "menu.rotate90",
    group: "main",
    synonyms: { ru: ["повернуть", "поворот", "90"], en: ["rotate", "turn", "90"] },
    icon: "redo",
    surfaces: ["menu", "panel", "palette"],
    enabled: hasRotatable,
    unavailable: "search.notRotatable",
    run: (ctx) => rotateWidgets(ctx.board, ctx.ids, 90),
  },
  {
    id: "resetRotation",
    needs: "unlocked",
    applies: objectsWhere((w) => w.some(isRotatable)),
    label: () => "menu.resetRotation",
    group: "main",
    synonyms: { ru: ["поворот", "сбросить", "выровнять"], en: ["rotation", "reset", "straighten"] },
    icon: "undo",
    surfaces: ["menu", "panel", "palette"],
    enabled: hasTurned,
    unavailable: "search.needTurned",
    run: (ctx) => setWidgetRotation(ctx.board, ctx.ids, 0),
  },
  {
    id: "rotateLeft15",
    needs: "unlocked",
    label: () => "menu.rotateLeft15",
    group: "main",
    synonyms: { ru: ["повернуть", "влево", "15"], en: ["rotate", "left", "15"] },
    icon: "undo",
    shortcut: { key: "arrowleft", mod: true, shift: true },
    surfaces: [],
    enabled: hasRotatable,
    run: (ctx) => rotateWidgets(ctx.board, ctx.ids, -15),
  },
  {
    id: "rotateRight15",
    needs: "unlocked",
    label: () => "menu.rotateRight15",
    group: "main",
    synonyms: { ru: ["повернуть", "вправо", "15"], en: ["rotate", "right", "15"] },
    icon: "redo",
    shortcut: { key: "arrowright", mod: true, shift: true },
    surfaces: [],
    enabled: hasRotatable,
    run: (ctx) => rotateWidgets(ctx.board, ctx.ids, 15),
  },
  {
    id: "info",
    needs: "read",
    // A menu row only on a frame (T322 B): its card opens the agent's task, which the
    // properties panel does not; for every other object «Свойства…» shows the id.
    applies: objectsWhere((w) => w.length === 1 && w[0]!.type === "frame"),
    label: () => "menu.info",
    group: "main",
    synonyms: { ru: ["информация", "сведения", "id"], en: ["info", "details", "id"] },
    icon: "info",
    surfaces: ["menu", "panel", "palette"],
    enabled: singleSelected,
    unavailable: "search.oneObject",
    run: (ctx) => {
      const widget = ctx.widgets.find((candidate) => candidate.id === ctx.ids[0]);
      if (widget) ctx.info(widget);
    },
  },
  {
    id: "front",
    label: () => "menu.front",
    group: "arrange",
    synonyms: { ru: ["наверх", "передний план", "слой"], en: ["front", "bring to front", "layer"] },
    icon: "layer-top",
    shortcut: { key: "]", mod: true, shift: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => reorderWidgets(ctx.board, ctx.ids, "front"),
  },
  {
    id: "forward",
    label: () => "menu.forward",
    group: "arrange",
    synonyms: { ru: ["выше", "слой", "вперёд"], en: ["forward", "raise", "layer"] },
    icon: "layer-up",
    shortcut: { key: "]", mod: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => reorderWidgets(ctx.board, ctx.ids, "forward"),
  },
  {
    id: "backward",
    label: () => "menu.backward",
    group: "arrange",
    synonyms: { ru: ["ниже", "слой", "назад"], en: ["backward", "lower", "layer"] },
    icon: "layer-down",
    shortcut: { key: "[", mod: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => reorderWidgets(ctx.board, ctx.ids, "backward"),
  },
  {
    id: "back",
    label: () => "menu.back",
    group: "arrange",
    synonyms: { ru: ["вниз", "задний план", "слой"], en: ["back", "send to back", "layer"] },
    icon: "layer-bottom",
    shortcut: { key: "[", mod: true, shift: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => reorderWidgets(ctx.board, ctx.ids, "back"),
  },
  {
    id: "lock",
    label: (ctx) => (allLocked(selectedWidgets(ctx)) ? "menu.unlock" : "menu.lock"),
    group: "arrange",
    synonyms: { ru: ["закрепить", "открепить", "блокировать"], en: ["lock", "unlock", "freeze"] },
    icon: "lock",
    shortcut: { key: "l", mod: true, shift: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => {
      const locked = allLocked(selectedWidgets(ctx));
      if (locked) {
        const foreign = foreignLock(selectedWidgets(ctx), ctx);
        if (foreign) {
          ctx.refuseUnlock(lockAuthorName(foreign) ?? "");
          return;
        }
      }
      setLocked(
        ctx.board,
        ctx.ids,
        !locked,
        ctx.actor.id ? { id: ctx.actor.id, name: ctx.actor.name } : null,
      );
    },
  },
  {
    id: "unlockAll",
    applies: onCanvas,
    label: () => "lock.unlockAll",
    group: "main",
    synonyms: { ru: ["открепить", "снять блокировку", "все"], en: ["unlock", "release", "all"] },
    icon: "unlock",
    surfaces: ["menu", "palette"],
    // The caller's own locks, plus everything when the caller is a board manager.
    enabled: (ctx) =>
      ctx.widgets.some(
        (widget) => widget.locked && canUnlock(widget, ctx.actor.id, ctx.canManage),
      ),
    unavailable: "search.nothingLocked",
    run: (ctx) => {
      const ids = ctx.widgets
        .filter((widget) => widget.locked && canUnlock(widget, ctx.actor.id, ctx.canManage))
        .map((widget) => widget.id);
      if (ids.length) setLocked(ctx.board, ids, false);
    },
  },
  {
    // One object starts a line to the next one clicked, two are joined at once (ADR-367).
    id: "connect",
    label: () => "inspector.connect",
    group: "main",
    synonyms: { ru: ["соединить", "связать", "стрелка", "линия"], en: ["connect", "link objects", "arrow", "line"] },
    icon: "connector",
    surfaces: ["panel", "palette"],
    enabled: (ctx) => {
      const selected = selectedWidgets(ctx);
      return Boolean(ctx.connect) && (selected.length === 1 || selected.length === 2) && selected.every(canConnect);
    },
    unavailable: (ctx) => (hasSelection(ctx) ? "inspector.connectHint" : "search.needSelection"),
    run: (ctx) => ctx.connect?.(),
  },
  {
    id: "tidy",
    applies: objectsWhere((w) => w.length > 1 || w[0]?.type === "frame"),
    label: () => "tidy.action",
    group: "main",
    synonyms: { ru: ["упорядочить", "прибрать", "порядок"], en: ["tidy", "arrange", "order"] },
    icon: "tidy",
    surfaces: ["menu", "panel", "palette"],
    enabled: (ctx) => hasSelection(ctx) && Boolean(ctx.tidy),
    unavailable: "search.needSelection",
    run: (ctx) => ctx.tidy?.(ctx.ids),
  },
  {
    id: "group",
    applies: objectsWhere((w) => w.length > 1),
    label: () => "menu.group",
    group: "arrange",
    synonyms: { ru: ["сгруппировать", "группа", "объединить"], en: ["group", "combine"] },
    icon: "group-make",
    shortcut: { key: "g", mod: true, always: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: isGroupable,
    unavailable: "search.needTwo",
    run: (ctx) => {
      const groupId = groupWidgets(ctx.board, [...ctx.ids]);
      if (!groupId) return;
      // Select every member, so the badge and the next drag treat it as one group.
      ctx.select(
        [...ctx.board.widgets.values()]
          .filter((widget) => widget.groupId === groupId)
          .map((widget) => widget.id),
      );
    },
  },
  {
    id: "ungroup",
    applies: objectsWhere((w) => w.length > 1),
    label: () => "menu.ungroup",
    group: "arrange",
    synonyms: { ru: ["разгруппировать", "разъединить"], en: ["ungroup", "separate"] },
    icon: "group-break",
    shortcut: { key: "g", mod: true, shift: true, always: true },
    surfaces: ["menu", "panel", "palette"],
    enabled: selectionHasGroup,
    unavailable: "search.notGrouped",
    run: (ctx) => ungroupWidgets(ctx.board, [...ctx.ids]),
  },
  {
    // A frame's own rows (T322 C4): they were hand-made menu items in `boardMenu.ts`.
    id: "frame.cover",
    applies: objectsWhere((w) => w.length === 1 && w[0]!.type === "frame"),
    label: (ctx) => (ctx.board.meta.get("coverFrameId") === ctx.ids[0] ? "home.useBoardCover" : "home.makeCover"),
    group: "main",
    synonyms: { ru: ["обложка", "обложкой", "превью"], en: ["cover", "thumbnail", "preview"] },
    icon: "image",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => singleSelected(ctx) && selectedWidgets(ctx)[0]?.type === "frame",
    unavailable: "search.oneObject",
    run: (ctx) => {
      const id = ctx.ids[0];
      if (!id) return;
      ctx.board.transact(() => {
        if (ctx.board.meta.get("coverFrameId") === id) ctx.board.meta.delete("coverFrameId");
        else ctx.board.meta.set("coverFrameId", id);
      });
    },
  },
  {
    id: "frame.toTable",
    needs: "unlocked",
    applies: objectsWhere((w) => w.length === 1 && w[0]!.type === "frame" && !isTableView(w[0]!)),
    label: () => "section.view.toTable",
    group: "main",
    synonyms: { ru: ["таблица", "в таблицу", "сетка"], en: ["table", "to table", "grid"] },
    icon: "table",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => {
      const frame = selectedWidgets(ctx)[0];
      return singleSelected(ctx) && frame?.type === "frame" && !frame.locked && !isTableView(frame);
    },
    unavailable: "search.needFrame",
    run: (ctx) => {
      const frame = selectedWidgets(ctx)[0];
      if (!frame || frame.locked) return;
      // A first table of a section with objects asks where they go (ADR-207).
      const objects = ctx.widgets.filter((widget) => widget.parentId === frame.id);
      if (!frame.layout && objects.length) openSectionLayout(frame.id);
      else if (ctx.t) setSectionView(ctx.board, frame.id, "table", ctx.t as Parameters<typeof setSectionView>[3]);
    },
  },
  {
    id: "frame.toFree",
    needs: "unlocked",
    applies: objectsWhere((w) => w.length === 1 && isTableView(w[0]!)),
    label: () => "section.view.toFree",
    group: "main",
    synonyms: { ru: ["раздел", "свободно", "убрать таблицу"], en: ["section", "free", "remove table"] },
    icon: "frame",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => {
      const frame = selectedWidgets(ctx)[0];
      return singleSelected(ctx) && Boolean(frame && isTableView(frame) && !frame.locked);
    },
    unavailable: "search.needFrame",
    run: (ctx) => {
      const frame = selectedWidgets(ctx)[0];
      if (!frame || frame.locked || !ctx.t) return;
      setSectionView(ctx.board, frame.id, "free", ctx.t as Parameters<typeof setSectionView>[3]);
      ctx.notice?.(ctx.t("section.view.removed"));
    },
  },
  {
    // A picture's own rows (T322 C2): they were a small `⋯` list of the image bar.
    id: "image.naturalSize",
    needs: "unlocked",
    applies: objectsWhere((w) => w.length === 1 && w[0]!.type === "image"),
    label: () => "image.naturalSize",
    group: "main",
    synonyms: { ru: ["исходный размер", "оригинальный размер", "размер"], en: ["natural size", "original size", "size"] },
    icon: "fit",
    surfaces: ["menu", "palette"],
    enabled: (ctx) => singleSelected(ctx) && selectedWidgets(ctx).some((widget) => widget.type === "image" && !widget.locked),
    unavailable: "search.oneObject",
    run: (ctx) => {
      const id = ctx.ids[0];
      if (id) fitImageToNaturalSize(ctx.board, id);
    },
  },
  {
    id: "image.downloadOriginal",
    needs: "read",
    applies: objectsWhere((w) => w.length === 1 && w[0]!.type === "image"),
    label: () => "image.downloadOriginal",
    group: "main",
    synonyms: { ru: ["скачать", "оригинал", "файл"], en: ["download", "original", "file"] },
    icon: "download",
    surfaces: ["menu", "palette"],
    // Only with `board.export` (ADR-275): without it the app gives no download function.
    enabled: (ctx) =>
      Boolean(ctx.downloadOriginal) && singleSelected(ctx) && selectedWidgets(ctx).some((widget) => Boolean(widget.fileId)),
    unavailable: "search.oneObject",
    run: (ctx) => {
      const file = selectedWidgets(ctx)[0]?.fileId;
      if (file) ctx.downloadOriginal?.(file);
    },
  },
  {
    // The explicit way into the properties panel (ADR-321): `⋯` opens this menu, and the
    // panel is a row of it, a key and a search result, never a side effect of selecting.
    id: "properties",
    needs: "read",
    label: () => "menu.properties",
    group: "arrange",
    synonyms: {
      ru: ["свойства", "настройки объекта", "панель свойств", "параметры"],
      en: ["properties", "object settings", "inspector", "details panel"],
    },
    icon: "panel",
    shortcut: { key: "enter", alt: true },
    surfaces: ["menu", "palette"],
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => ctx.openProperties?.(),
  },
  {
    id: "delete",
    needs: "unlocked",
    label: () => "menu.delete",
    group: "danger",
    synonyms: { ru: ["удалить", "стереть", "убрать"], en: ["delete", "remove", "erase"] },
    icon: "trash",
    shortcut: { key: ["backspace", "delete"] },
    surfaces: ["menu", "panel", "palette"],
    danger: true,
    enabled: hasSelection,
    unavailable: "search.needSelection",
    run: (ctx) => {
      if (ctx.deleteSelection) ctx.deleteSelection(ctx.ids);
      else {
        deleteWidgets(ctx.board, [...ctx.ids]);
        ctx.select([]);
      }
    },
  },
  ...TEXT_STYLE_COMMANDS,
  ...SELECTION_COMMANDS,
];

