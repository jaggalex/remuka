import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import {
  addAllFrames,
  addPresentationSlide,
  addPresentationSlides,
  copyFragment,
  copyScope,
  movePresentationSlide,
  pasteFragment,
  patchWidget,
  removePresentationSlide,
  slideLabel,
  type BoardDocument,
} from "@remo/doc";
import {
  DECK_FORMAT_IDS,
  DECK_FORMATS,
  DECK_THEME_BY_ID,
  type DeckFormatId,
  type DeckLayoutId,
  type DeckThemeId,
} from "@remo/deck";
import { kindOf, type Widget } from "@remo/model";
import { requestDeckNotes } from "./noteRequest";
import {
  Badge,
  Button,
  ConfirmDialog,
  Icon,
  IconButton,
  Menu,
  Segmented,
  type MenuItem,
} from "@remo/ui";
import { copyNotice } from "../copyNotice";
import { useI18n } from "../i18n";
import { useNotices } from "../notices";
import { loadSettings } from "../settings";
import { areaAt, placeMenu } from "../selection-ui/placement";
import { DeckCheck } from "./DeckCheck";
import { checkDeck, DECK_ISSUE_LABEL, type DeckIssue } from "./checkDeck";
import { DeckGallery } from "./DeckGallery";
import { DeckEmptyState, DeckFooter, DeckThemePicker } from "./DeckPanelParts";
import { deckHeaderCountText, firstIssueBySlide } from "./deckPanelMetrics";
import { DeckThumb, deckThumbScene } from "./DeckThumb";
import { createDeckSlide } from "./createSlide";
import {
  addableSelection,
  deckFormatOf,
  deckLayoutOf,
  deckThemeOf,
  isSlideOffFormat,
  slideDisplayName,
  SLIDE_TYPE_NAMES,
} from "./deckState";

/**
 * The deck panel (ADR-337, BUILD-BRIEF §6–10).
 *
 * A non-modal sheet under the room header: the canvas stays visible and the order is
 * still the document (`presentation`). The panel owns format and theme as two `meta`
 * writes, the sorter, and the way into the live show. It does not own the stage, notes
 * or the PDF job; those stay with their own surfaces and callbacks.
 */
export interface DeckPanelProps {
  board: BoardDocument;
  widgets: readonly Widget[];
  selectedIds: readonly string[];
  /** The ordered slide ids, already resolved by `presentationSlides`. */
  slides: readonly string[];
  canFacilitate: boolean;
  presenting: "local" | "remote" | null;
  presenterName: string | null;
  watching: boolean;
  /** The deck could not be read; the order is unchanged and the list is hidden. */
  error?: boolean;
  onRetry?: () => void;
  onTours?: () => void;
  onClose: () => void;
  onSelect: (ids: string[]) => void;
  onStart: () => void;
  onStartFrom: (slideId: string) => void;
  onWatch: () => void;
  /** Opens the export dialog with the deck scope; absent disables the button. */
  onExport?: () => void;
}

interface MenuState {
  id: string;
  left: number;
  top: number;
}

export function DeckPanel({
  board,
  widgets,
  selectedIds,
  slides,
  canFacilitate,
  presenting,
  presenterName,
  watching,
  error = false,
  onRetry,
  onTours,
  onClose,
  onSelect,
  onStart,
  onStartFrom,
  onWatch,
  onExport,
}: DeckPanelProps) {
  const { t, lang, count } = useI18n();
  const { notify } = useNotices();
  const format = deckFormatOf(board);
  const theme = DECK_THEME_BY_ID[deckThemeOf(board)];
  // One board snapshot and one signature map for the whole sorter: a card repaints
  // only when its own slide changed, and a selection click repaints none of them.
  const thumbScene = useMemo(
    () => deckThumbScene(board, widgets, slides, format, theme.id),
    [board, format, slides, theme.id, widgets],
  );
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [formatConfirm, setFormatConfirm] = useState<DeckFormatId | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  // The check is expensive (text metrics). It runs only while the check block is open,
  // once per document snapshot/order/format change; the block and the sorter share it.
  const issues = useMemo<readonly DeckIssue[]>(() => {
    if (!checkOpen) return [];
    const settings = loadSettings();
    return checkDeck({
      slides,
      widgets,
      format,
      fontFamily: settings.text.fontFamily,
      fontCap: settings.notes.fontCap,
    });
  }, [checkOpen, format, slides, widgets]);
  const issueBySlide = useMemo(() => firstIssueBySlide(issues), [issues]);
  const panelRef = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);
  const slideSet = useMemo(() => new Set(slides), [slides]);
  const entries = useMemo(
    () => slides.map((id) => byId.get(id)).filter((widget): widget is Widget => Boolean(widget)),
    [byId, slides],
  );
  const selectedOnBoard = useMemo(
    () => addableSelection(selectedIds, slideSet, byId),
    [byId, selectedIds, slideSet],
  );
  const frameCount = useMemo(
    () => widgets.filter((widget) => widget.type === "frame").length,
    [widgets],
  );
  const childCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const widget of widgets) {
      if (!widget.parentId) continue;
      counts.set(widget.parentId, (counts.get(widget.parentId) ?? 0) + 1);
    }
    return counts;
  }, [widgets]);
  const hasSelectedSlide = entries.some((widget) => selectedIds.includes(widget.id));
  const editable = canFacilitate && !presenting;
  const readOnly = !canFacilitate && !presenting;
  const closeMenu = useCallback(() => {
    setMenu(null);
    requestAnimationFrame(() => {
      const anchor = menuAnchor.current;
      if (anchor?.isConnected) anchor.focus();
      else panelRef.current?.querySelector<HTMLElement>(".deck-close")?.focus();
    });
  }, []);

  // The panel is non-modal, but focus still enters it: the close button is the first
  // stop in the brief's focus map. Leaving returns focus to the rail toggle.
  useEffect(() => {
    opener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.querySelector<HTMLElement>(".deck-close")?.focus();
    return () => {
      // The rail toggle is the panel's home: Escape always returns focus there, even
      // when the panel was opened by P or the palette rather than by a click on it.
      const toggle = document.querySelector<HTMLElement>(".tool-rail-deck");
      if (toggle) toggle.focus();
      else if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);

  // A chosen layout creates a slide and closes the gallery; focus lands on the new card.
  useEffect(() => {
    if (!focusId || !entries.some((widget) => widget.id === focusId)) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`deck-slide-${focusId}`)?.focus();
      setFocusId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [entries, focusId]);

  useEffect(() => {
    if (!menu) return;
    const first = document.querySelector<HTMLElement>(
      `[data-deck-menu="${menu.id}"] .rm-menu-item:not([aria-disabled="true"])`,
    );
    first?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-deck-menu]")) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menu]);

  const writeMeta = useCallback(
    (key: string, value: string) => {
      board.transact(() => board.meta.set(key, value));
    },
    [board],
  );

  const chooseFormat = (value: string) => {
    if (value !== "16:9" && value !== "4:3") return;
    if (value === format) return;
    if (entries.length > 0) setFormatConfirm(value);
    else writeMeta("deck_format", value);
  };

  const confirmFormat = () => {
    if (formatConfirm) writeMeta("deck_format", formatConfirm);
    setFormatConfirm(null);
  };

  const chooseTheme = (id: DeckThemeId) => writeMeta("deck_theme", id);

  const nameOf = (widget: Widget) => {
    const content = slideDisplayName(widget, widgets, lang);
    if (content) return content;
    const label = slideLabel(widget);
    if (label !== widget.id) return label;
    return t("presentation.untitled", {
      type: t(SLIDE_TYPE_NAMES[widget.type] ?? "presentation.object"),
    });
  };

  const lineOf = (widget: Widget) => {
    const layout = deckLayoutOf(widget);
    if (layout) return layout.name[lang];
    if (widget.type === "frame" && (childCount.get(widget.id) ?? 0) === 0) {
      return t("deck.blank");
    }
    return t(SLIDE_TYPE_NAMES[widget.type] ?? "presentation.object");
  };

  const move = (id: string, to: number) => movePresentationSlide(board, id, to);

  const remove = (id: string) => removePresentationSlide(board, id);

  const fit = (widget: Widget) => {
    if (widget.type !== "frame") return;
    const spec = DECK_FORMATS[format];
    patchWidget(board, widget.id, { width: spec.width, height: spec.height });
  };

  const duplicate = (id: string) => {
    const fragment = copyFragment(board, [id]);
    if (!fragment) return;
    const roots = pasteFragment(board, fragment, { offset: { x: 32, y: 32 } });
    const copy = roots[0];
    if (!copy) return;
    addPresentationSlide(board, copy);
    onSelect([copy]);
    const skipped = copyNotice(copyScope(board, [id]).left, widgets, [id], { t, lang });
    if (skipped) notify("info", { body: skipped });
  };

  const addSlide = (layout: DeckLayoutId | "blank") => {
    const created = createDeckSlide(board, {
      layout,
      format,
      themeId: theme.id,
      lang,
    });
    onSelect([created.frameId]);
    setGalleryOpen(false);
    setFocusId(created.frameId);
  };
  const addToDeck = (ids: readonly string[] | null) => {
    // Adding a frame to the deck is when the room needs a paper.
    if (!board.meta.get("deck_theme")) writeMeta("deck_theme", theme.id);
    if (ids) addPresentationSlides(board, ids);
    else addAllFrames(board);
  };
  const addSelected = () => addToDeck(selectedOnBoard);
  const addAll = () => addToDeck(null);

  const openMenu = useCallback((id: string, anchor: HTMLElement) => {
    menuAnchor.current = anchor;
    const rect = anchor.getBoundingClientRect();
    const point = placeMenu(
      areaAt(rect.left, rect.top, rect.width, rect.height),
      { width: 270, height: 268 },
      { width: window.innerWidth, height: window.innerHeight },
      "horizontal",
    );
    setMenu({ id, left: point.left, top: point.top });
  }, []);

  const menuItems = (widget: Widget): MenuItem[] => [
    {
      label: t("deck.duplicate"),
      icon: "duplicate",
      disabled: kindOf(widget.type).single,
      hint: kindOf(widget.type).single ? t("copy.timerOnly") : undefined,
      onSelect: () => {
        closeMenu();
        duplicate(widget.id);
      },
    },
    {
      label: t("deck.remove"),
      icon: "close",
      danger: true,
      onSelect: () => {
        closeMenu();
        remove(widget.id);
      },
    },
    { separator: true },
    { label: t("deck.notes"), icon: "comment", onSelect: () => { closeMenu(); requestDeckNotes(widget.id); } },
    { separator: true },
    {
      label: t("deck.startFrom"),
      icon: "present",
      disabled: !canFacilitate,
      onSelect: () => {
        closeMenu();
        onStartFrom(widget.id);
      },
    },
    {
      label: t("deck.fit"),
      icon: "fit",
      disabled: Boolean(widget.locked) || !isSlideOffFormat(widget, format),
      onSelect: () => {
        closeMenu();
        fit(widget);
      },
    },
  ];

  const focusCard = (id: string) => {
    document.getElementById(`deck-slide-${id}`)?.focus();
  };

  const onCardKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    widget: Widget,
    index: number,
  ) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onSelect([widget.id]);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove(widget.id);
      return;
    }
    if (event.key === "ArrowUp" && event.altKey) {
      event.preventDefault();
      move(widget.id, index - 1);
      return;
    }
    if (event.key === "ArrowDown" && event.altKey) {
      event.preventDefault();
      move(widget.id, index + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const previous = entries[index - 1];
      if (previous) focusCard(previous.id);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = entries[index + 1];
      if (next) focusCard(next.id);
      return;
    }
    if (event.key === "F10" && event.shiftKey) {
      event.preventDefault();
      openMenu(widget.id, event.currentTarget);
    }
  };

  const startDrag = (event: DragEvent, id: string) => {
    setDragId(id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  };

  const overCard = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!dragId) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDropAt(event.clientY < rect.top + rect.height / 2 ? index : index + 1);
  };

  const dropOn = (event: DragEvent) => {
    event.preventDefault();
    if (!dragId) return;
    const target = dropAt ?? slides.length;
    const from = slides.indexOf(dragId);
    if (from >= 0) {
      const to = target > from ? target - 1 : target;
      if (to !== from) movePresentationSlide(board, dragId, to);
    }
    setDragId(null);
    setDropAt(null);
  };

  const endDrag = () => {
    setDragId(null);
    setDropAt(null);
  };

  return (
    <>
      <aside
        ref={panelRef}
        className="deck-panel"
        role="dialog"
        aria-label={t("deck.title")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
            return;
          }
          if (galleryOpen || formatConfirm) return;
          if (
            event.key.toLowerCase() !== "p" ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey
          ) {
            return;
          }
          const target = event.target as HTMLElement | null;
          if (
            target?.closest(
              "textarea, select, [contenteditable='true'], input:not([type='radio']):not([type='checkbox'])",
            )
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <header className="deck-panel-head">
          <h2 className="deck-panel-title">{t("deck.title")}</h2>
          <span className="deck-count">
            {deckHeaderCountText(
              entries.length,
              t,
              (n) => count("slides", n),
            )}
          </span>
          {onTours && <Button size="compact" onClick={onTours}>{t("tour.entry")}</Button>}
          <IconButton
            icon="close"
            size="compact"
            label={t("presentation.close")}
            className="deck-close"
            onClick={onClose}
          />
        </header>

        {editable && (
          <>
            <div className="deck-controls">
              <Segmented
                label={t("deck.format")}
                value={format}
                onChange={chooseFormat}
                options={DECK_FORMAT_IDS.map((id) => ({ value: id, label: id }))}
              />
              <Button
                variant="secondary"
                size="compact"
                icon="check"
                className="deck-check-button"
                disabled={entries.length === 0}
                onClick={() => setCheckOpen((open) => !open)}
              >
                {t("deck.check")}
              </Button>
              {/* The PDF scope is an export-job follow-up; the app passes its dialog opener. */}
              <Button
                variant="secondary"
                size="compact"
                icon="download"
                disabled={!onExport || entries.length === 0}
                onClick={onExport}
              >
                {t("deck.pdf")}
              </Button>
            </div>

            <DeckThemePicker theme={theme} onChoose={chooseTheme} />
          </>
        )}

        {editable && checkOpen && (
          <DeckCheck
            issues={issues}
            slides={slides}
            names={entries.map((widget) => nameOf(widget))}
            widgets={widgets}
            onSelect={onSelect}
            onFit={fit}
            onHide={() => setCheckOpen(false)}
          />
        )}

        <div className="deck-scroll">
          {presenting && (
            <div className="deck-notice is-info deck-presenting">
              <Icon name="present" size={16} />
              <div className="deck-notice-body">
                <strong className="deck-presenting-title">
                  {t("deck.presenting", {
                    name: presenterName ?? t("presentation.someone"),
                  })}
                </strong>
                <span className="deck-presenting-note">
                  {presenting === "local"
                    ? t("deck.presenting.self")
                    : watching
                      ? t("deck.watching")
                      : t("deck.presenting.note")}
                </span>
              </div>
              {presenting === "remote" && !watching && (
                <Button
                  variant="primary"
                  size="compact"
                  className="deck-notice-action"
                  onClick={onWatch}
                >
                  {t("presentation.watch")}
                </Button>
              )}
            </div>
          )}

          {error ? (
            <div className="deck-notice is-danger" role="alert">
              <Icon name="alert" size={16} />
              <div className="deck-notice-body">
                <strong>{t("deck.error.title")}</strong>
                <span>{t("deck.error.body")}</span>
              </div>
              {onRetry && (
                <Button
                  variant="secondary"
                  size="compact"
                  className="deck-notice-action"
                  onClick={onRetry}
                >
                  {t("deck.error.retry")}
                </Button>
              )}
            </div>
          ) : entries.length === 0 ? (
            readOnly ? (
              <p className="deck-readonly deck-readonly-empty">{t("deck.empty.readonly")}</p>
            ) : (
              <DeckEmptyState
                selectedCount={selectedOnBoard.length}
                frameCount={frameCount}
                onAddSlide={() => setGalleryOpen(true)}
                onAddSelected={addSelected}
                onAddAll={addAll}
              />
            )
          ) : (
            <ul className="deck-list" role="listbox" aria-label={t("deck.title")}>
              {entries.map((widget, index) => {
                const selected = selectedIds.includes(widget.id);
                const off = isSlideOffFormat(widget, format);
                const issue = issueBySlide.get(widget.id);
                const dropClass =
                  dropAt === index
                    ? " is-drop-before"
                    : dropAt === index + 1
                      ? " is-drop-after"
                      : "";
                return (
                  <li key={widget.id} className="deck-list-item">
                    <div
                      id={`deck-slide-${widget.id}`}
                      className={`deck-card${selected ? " is-selected" : ""}${
                        dragId === widget.id ? " is-dragging" : ""
                      }${dropClass}`}
                      role="option"
                      aria-selected={selected}
                      aria-label={t("deck.card", { n: index + 1, name: nameOf(widget) })}
                      tabIndex={
                        editable && (selected || (!hasSelectedSlide && index === 0)) ? 0 : -1
                      }
                      data-format={format}
                      onClick={editable ? () => onSelect([widget.id]) : undefined}
                      onKeyDown={
                        editable
                          ? (event) => onCardKeyDown(event, widget, index)
                          : undefined
                      }
                      onDragOver={editable ? (event) => overCard(event, index) : undefined}
                      onDrop={editable ? dropOn : undefined}
                      onContextMenu={
                        editable
                          ? (event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              openMenu(widget.id, event.currentTarget);
                            }
                          : undefined
                      }
                    >
                      <span className="deck-card-number" aria-hidden="true">
                        {index + 1}
                      </span>
                      <span className="deck-card-thumb" aria-hidden="true">
                        <DeckThumb
                          board={board}
                          widgets={widgets}
                          scene={thumbScene}
                          slideId={widget.id}
                          format={format}
                        />
                        {(issue || off) && (
                          <span className={`deck-card-dot${issue ? " is-issue" : ""}`} />
                        )}
                      </span>
                      <span className="deck-card-main">
                        <span className="deck-card-title">{nameOf(widget)}</span>
                        {issue ? (
                          <span
                            className={`deck-card-line deck-card-issue${
                              selected ? " is-selected" : ""
                            }`}
                          >
                            {t(DECK_ISSUE_LABEL[issue.kind])}
                          </span>
                        ) : widget.agent || off ? (
                          <span className="deck-card-badges">
                            {widget.agent && <Badge tone="neutral">{t("deck.agent")}</Badge>}
                            {off && <Badge tone="warning">{t("deck.offFormat")}</Badge>}
                          </span>
                        ) : (
                          <span className="deck-card-line">{lineOf(widget)}</span>
                        )}
                        {editable && (
                          <span className="deck-card-actions">
                            <IconButton
                              icon="chevron-down"
                              size="compact"
                              className="deck-move is-up"
                              label={t("deck.up")}
                              tabIndex={-1}
                              disabled={index === 0}
                              onClick={(event) => {
                                event.stopPropagation();
                                move(widget.id, index - 1);
                              }}
                            />
                            <IconButton
                              icon="chevron-down"
                              size="compact"
                              className="deck-move"
                              label={t("deck.down")}
                              tabIndex={-1}
                              disabled={index === entries.length - 1}
                              onClick={(event) => {
                                event.stopPropagation();
                                move(widget.id, index + 1);
                              }}
                            />
                            <IconButton
                              icon="more"
                              size="compact"
                              label={t("deck.more")}
                              tabIndex={-1}
                              onClick={(event) => {
                                event.stopPropagation();
                                openMenu(widget.id, event.currentTarget);
                              }}
                            />
                          </span>
                        )}
                      </span>
                      {editable && (
                        <span
                          className="deck-card-grip"
                          draggable
                          onDragStart={(event) => startDrag(event, widget.id)}
                          onDragEnd={endDrag}
                          aria-hidden="true"
                        >
                          <Icon name="grip" size={16} />
                        </span>
                      )}
                      {menu?.id === widget.id && (
                        <div
                          className="deck-card-menu"
                          style={{ left: menu.left, top: menu.top }}
                          data-deck-menu={widget.id}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <Menu
                            label={t("deck.menu")}
                            width={270}
                            onClose={closeMenu}
                            items={menuItems(widget)}
                          />
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {editable && entries.length > 0 && (
          <DeckFooter
            selectedCount={selectedOnBoard.length}
            frameCount={frameCount}
            onAddSlide={() => setGalleryOpen(true)}
            onAddSelected={addSelected}
            onAddAll={addAll}
            onStart={onStart}
          />
        )}

        {readOnly && entries.length > 0 && (
          <footer className="deck-readonly-foot">
            <p className="deck-readonly">{t("deck.readonly")}</p>
          </footer>
        )}
      </aside>

      {formatConfirm && (
        <ConfirmDialog
          title={t("deck.format.confirmTitle")}
          confirmLabel={t("deck.format.confirm")}
          tone="accent"
          onCancel={() => setFormatConfirm(null)}
          onConfirm={confirmFormat}
        >
          {t("deck.format.confirmBody")}
        </ConfirmDialog>
      )}

      {galleryOpen && editable && (
        <DeckGallery
          theme={theme}
          format={format}
          onPick={addSlide}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </>
  );
}
