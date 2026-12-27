import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon, IconButton, type IconName } from "@remo/ui";
import { ContextSubmenu } from "./ContextSubmenu";
import { useI18n } from "./i18n";
import { areaAt, placeMenu } from "./selection-ui/placement";
import { useDismiss } from "./useDismiss";
import { useSubmenuAim } from "./useSubmenuAim";

/** One swatch of a colour grid. */
export interface MenuGridChoice {
  value: string;
  label: string;
}

/** The palette grid a row opens instead of acting (ADR-267 §3). */
export interface MenuGrid {
  title: string;
  /** Swatches (default) or a list of named values with the current one checked. */
  layout?: "swatches" | "list";
  caption?: string;
  choices: MenuGridChoice[];
  /** The current value as lower-case hex, or "" when the selection disagrees. */
  current: string;
  pick: (value: string) => void;
  /** A visible row in the main menu stays in sync with edits from other tabs. */
  inline?: { subscribe: (listener: () => void) => () => void; read: () => string };
  /** A named choice under the grid ("Same as the column"). */
  reset?: { label: string; active: boolean; pick: () => void };
}

/** One row of the canvas menu, built from a registry command. */
export interface MenuItem {
  /** The registry id the row runs (ADR-050): a row without one is a defect. */
  commandId?: string;
  label: string;
  visibleLabel?: string;
  icon?: IconName;
  /** The keys, already formatted for display. */
  shortcut?: string;
  keyShortcuts?: string;
  disabled?: boolean;
  /** Why the row is off, in words: its hover title and its description (ADR-367). */
  reason?: string;
  checked?: boolean;
  checkRole?: "menuitemcheckbox";
  danger?: boolean;
  action?: () => void;
  grid?: MenuGrid;
  stepper?: MenuStepper;
  pairedWithNext?: boolean;
  /** Rows this row opens beside it (ADR-322 §3); a submenu may hold one more level. */
  submenu?: { groups: MenuItem[][] };
  /** One row of icon buttons — the clipboard row (ADR-322 §4); `label` names the group. */
  iconRow?: MenuItem[];
}

interface MenuStepper {
  subscribe: (listener: () => void) => () => void;
  read: () => number;
  write: (next: number) => void;
  lower: string; higher: string; empty: string; hint: string;
}

export function MenuStepControl({ item, control }: { item: MenuItem; control: MenuStepper }) {
  const value = useSyncExternalStore(control.subscribe, control.read);
  // A menu item stays focusable when its step reaches a boundary. Disabling a
  // focused native button would send focus to the page and lose the menu's Escape.
  function step(delta: number) {
    const next = control.read() + delta;
    if (!item.disabled && next >= 0 && next <= 999) control.write(next);
  }
  return <div className="context-menu-stepper" data-command={item.commandId} role="group" aria-label={item.label}>
    <span>{item.label}</span>
    <IconButton role="menuitem" tabIndex={-1} label={control.lower} icon="minus" size="compact" variant="secondary"
      disabled={item.disabled} aria-disabled={item.disabled || value <= 0}
      className={value <= 0 ? "is-disabled" : undefined} onClick={() => step(-1)} />
    <output aria-label={item.label}>{value || control.empty}</output>
    <IconButton role="menuitem" tabIndex={-1} label={control.higher} icon="plus" size="compact" variant="secondary"
      disabled={item.disabled} aria-disabled={item.disabled || value >= 999}
      className={value >= 999 ? "is-disabled" : undefined} onClick={() => step(1)} />
    <small>{control.hint}</small>
  </div>;
}

export interface MenuState {
  /** Client coordinates of the click that opened the menu. */
  x: number;
  y: number;
  /** What was right-clicked: "Sticky note", "3 objects", "Column “Doing”". */
  title: string;
  /** One line under the title when the whole target is stopped by one thing, e.g. a lock. */
  note?: string;
  /** What the line is about; a lock unless said otherwise. */
  noteIcon?: "lock" | "info";
  /** Separated groups in reading order (ADR-267 §3). */
  groups: MenuItem[][];
  /**
   * The button that opened the menu (`⋯`, ADR-321): Escape gives focus back to it. The bar
   * keeps a click from moving focus (ObjectBar), so the focused element is not the opener.
   */
  returnFocus?: HTMLElement;
  /** A pointer-opened part menu returns focus to its header but stays at the pointer. */
  anchor?: HTMLElement | null;
}

/** Rows that can take focus: disabled ones stay reachable but do nothing. */
const ROWS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';

function focusables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(ROWS)).filter((row) => !row.hasAttribute("disabled"));
}

const available = (row: HTMLElement) => row.getAttribute("aria-disabled") !== "true";

/**
 * Where up and down stop in the main list: every row, but a row of icon buttons once —
 * left and right move inside it (ADR-322 §4). The first plain row is where focus lands.
 */
function stops(container: HTMLElement | null): HTMLElement[] {
  return focusables(container).filter((element) => {
    const row = element.closest(".context-menu-icon-row");
    return !row || focusables(row as HTMLElement)[0] === element;
  });
}

function firstStop(container: HTMLElement | null): HTMLElement | undefined {
  const list = stops(container).filter(available);
  return list.find((element) => !element.closest(".context-menu-icon-row")) ?? list[0];
}

function moveStop(container: HTMLElement | null, step: number): void {
  const list = stops(container);
  if (!list.length) return;
  const active = document.activeElement as HTMLElement | null;
  const row = active?.closest(".context-menu-icon-row");
  const current = row ? list.find((element) => row.contains(element)) : active;
  const at = current ? list.indexOf(current) : -1;
  const next = at === -1 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length;
  for (let offset = 0; offset < list.length; offset += 1) {
    const row = list[(next + offset * step + list.length) % list.length];
    if (!row || !available(row)) continue;
    row.focus();
    return;
  }
}

function move(container: HTMLElement | null, step: number): void {
  const list = focusables(container);
  if (!list.length) return;
  const at = list.indexOf(document.activeElement as HTMLElement);
  const next = at === -1 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length;
  list[next]?.focus();
}

export function InlinePalette({ grid, disabled }: { grid: MenuGrid; disabled?: boolean }) {
  const current = useSyncExternalStore(grid.inline!.subscribe, grid.inline!.read);
  return <div className="context-menu-inline-palette" role="group" aria-label={grid.title}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      move(event.currentTarget, event.key === "ArrowLeft" ? -1 : 1);
    }}>
    <span>{grid.caption ?? grid.title}</span>
    <div className="context-menu-swatch-grid" role="presentation">
      {grid.choices.slice(0, 7).map(choice =>
        <button key={choice.value} type="button" role="menuitemradio" tabIndex={-1}
          disabled={disabled} aria-checked={choice.value === current} aria-label={choice.label}
          title={choice.label} className="context-menu-swatch" style={{background: choice.value}}
          onClick={() => grid.pick(choice.value)} />)}
    </div>
  </div>;
}

/**
 * Canvas context menu.
 *
 * The rows come from `boardMenu.ts`, which builds them from the command registry
 * (ADR-050): this component knows about groups, icons, keys and the colour grid, but not
 * about a single action. The mockup's shape — paper, ink outline, a hard 3 px shadow, a
 * title, grouped rows 36 px high, the dangerous row last — is ADR-267 §3.
 */
export function ContextMenu({ state, onClose }: { state: MenuState | null; onClose: () => void }) {
  const { t } = useI18n();
  const noteId = useId();
  const ref = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  /** What held focus before the menu opened; Escape gives it back (T6). */
  const opener = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const [openGrid, setOpenGrid] = useState<number | null>(null);
  const [gridPlacement, setGridPlacement] = useState<{ left: number; top: number } | null>(null);
  const aim = useSubmenuAim();

  useLayoutEffect(() => {
    if (!state) {
      setPlacement(null);
      setOpenGrid(null);
      setGridPlacement(null);
      return;
    }
    // Captured before the first row takes focus, so Escape can hand focus back to the
    // canvas (or the bar) that was active when the menu opened (T6).
    opener.current = state.returnFocus ?? (document.activeElement as HTMLElement | null);
    setOpenGrid(null);
    setGridPlacement(null);
    const place = () => {
      const node = ref.current;
      if (!node) return;
      const button = state.anchor === null ? undefined : state.anchor ?? state.returnFocus;
      // A turned screen may have replaced the button the menu hangs on.
      const anchor = button?.isConnected ? button.getBoundingClientRect() : undefined;
      setPlacement(placeMenu(
        anchor ?? areaAt(state.x, state.y, 0, 0),
        node.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        "vertical",
        anchor ? 6 : 0,
      ));
    };
    place();
    const turned = () => {
      // An open submenu stands beside a row that is about to move.
      setOpenGrid(null);
      setGridPlacement(null);
      place();
    };
    window.addEventListener("resize", turned);
    return () => window.removeEventListener("resize", turned);
  }, [state]);

  // The menu takes focus when it opens; without it a keyboard user reaches nothing.
  useLayoutEffect(() => {
    if (!state || !placement || ref.current?.contains(document.activeElement)) return;
    firstStop(ref.current)?.focus();
  }, [state, placement]);

  // Escape closes the grid first, then the menu; either way focus comes back to where
  // it was before the right click.
  useEffect(() => {
    if (!state) return;
    return () => {
      // A row still waiting for the pointer belongs to the menu that is closing.
      aim.cancel();
      // A row may have opened something that takes focus itself (the column title
      // editor, a dialog). Only an ordinary close gives focus back to the canvas.
      const active = document.activeElement;
      const insideMenu =
        active == null ||
        active === document.body ||
        ref.current?.contains(active) ||
        gridRef.current?.contains(active);
      if (insideMenu) opener.current?.focus?.();
      opener.current = null;
    };
  }, [state, aim]);

  useDismiss({
    open: state !== null,
    inside: (target) => Boolean(ref.current?.contains(target) || gridRef.current?.contains(target)),
    onClose,
    onWheel: true,
    tapOnlyCloses: true,
  });

  const closeGrid = useCallback(() => {
    const at = openGrid;
    setOpenGrid(null);
    setGridPlacement(null);
    if (at != null) {
      const row = ref.current?.querySelector<HTMLElement>(`[data-row="${at}"]`);
      row?.focus();
      if (row && document.activeElement !== row) requestAnimationFrame(() => row.focus());
    }
  }, [openGrid]);

  const openGridAt = useCallback((index: number) => {
    setOpenGrid(index);
    setGridPlacement(null);
  }, []);

  // The grid sits beside its row, flipped left when the right edge is close, and never
  // below the viewport: the last swatch must stay clickable (ADR-045).
  useLayoutEffect(() => {
    if (openGrid == null || !gridRef.current) return;
    const row = ref.current?.querySelector<HTMLElement>(`[data-row="${openGrid}"]`);
    if (!row) return;
    setGridPlacement(placeMenu(
      row.getBoundingClientRect(),
      gridRef.current.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      "horizontal",
      4,
    ));
  }, [openGrid]);

  // Placed and visible: only now can a swatch take focus (a hidden node cannot).
  useLayoutEffect(() => {
    if (openGrid == null || !gridPlacement || gridRef.current?.contains(document.activeElement)) return;
    focusables(gridRef.current)[0]?.focus();
  }, [openGrid, gridPlacement]);

  if (!state) return null;

  const run = (item: MenuItem, index: number) => {
    if (item.disabled) return;
    if (item.grid || item.submenu) {
      openGridAt(index);
      return;
    }
    item.action?.();
    onClose();
  };

  const onMenuKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveStop(ref.current, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveStop(ref.current, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      stops(ref.current).find(available)?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      const list = stops(ref.current).filter(available);
      list[list.length - 1]?.focus();
    } else if (
      (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
      (event.target as HTMLElement).closest(".context-menu-icon-row")
    ) {
      event.preventDefault();
      const buttons = focusables((event.target as HTMLElement).closest(".context-menu-icon-row") as HTMLElement);
      const at = buttons.indexOf(event.target as HTMLElement);
      const step = event.key === "ArrowRight" ? 1 : -1;
      buttons[(at + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
      const row = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
      const index = row ? Number(row.dataset.row) : -1;
      const item = index >= 0 ? state.groups.flat()[index] : undefined;
      if (item && (event.key !== "ArrowRight" || item.grid || item.submenu)) {
        event.preventDefault();
        event.stopPropagation();
        run(item, index);
      } else if (event.key === "ArrowRight") {
        // Nothing to open to the right: keep the key from scrolling the board.
        event.preventDefault();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab") {
      // A menu is not a tab stop: leaving it closes it, as every desktop menu does.
      event.preventDefault();
      onClose();
    }
  };

  const onGridKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // A list submenu reads like a menu: up and down step one row, left goes back.
    const open = openGrid != null ? state.groups.flat()[openGrid] : undefined;
    if (open?.grid?.layout === "list") {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        move(gridRef.current, event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        closeGrid();
        return;
      }
    }
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      move(gridRef.current, event.key === "ArrowDown" ? 7 : 1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      move(gridRef.current, event.key === "ArrowUp" ? -7 : -1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeGrid();
    } else if (event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
  };

  const flat = state.groups.flat();
  const indexOf = (item: MenuItem) => flat.indexOf(item);
  const gridItem = openGrid != null ? flat[openGrid] : undefined;
  const renderItem = (item: MenuItem, paired = false) => {
    const index = indexOf(item);
    if (item.stepper) return <MenuStepControl key={item.commandId} item={item} control={item.stepper} />;
    if (item.grid?.inline) return <InlinePalette key={item.commandId} grid={item.grid} disabled={item.disabled} />;
    if (item.iconRow) {
      return (
        <div key={`icons-${item.label}`} className="context-menu-icon-row" role="group" aria-label={item.label}>
          {item.iconRow.map((button) => (
            <IconButton
              key={button.commandId}
              role="menuitem"
              tabIndex={-1}
              data-command={button.commandId}
              label={button.shortcut ? `${button.label} (${button.shortcut})` : button.label}
              title={button.reason ?? (button.shortcut ? `${button.label} ${button.shortcut}` : button.label)}
              icon={button.icon ?? "more"}
              variant="ghost"
              disabled={button.disabled}
              onClick={() => {
                if (button.disabled) return;
                button.action?.();
                onClose();
              }}
            />
          ))}
        </div>
      );
    }
    return (
      <button
        key={`${index}-${item.label}`}
        type="button"
        role={item.checkRole ?? "menuitem"}
        data-row={index}
        data-command={item.commandId}
        tabIndex={-1}
        className={item.danger ? "context-menu-item danger" : "context-menu-item"}
        aria-label={item.visibleLabel ? item.label : undefined}
        aria-disabled={item.disabled || undefined}
        title={item.reason}
        aria-checked={item.checked}
        aria-keyshortcuts={item.keyShortcuts}
        aria-haspopup={item.grid || item.submenu ? "menu" : undefined}
        aria-expanded={item.grid || item.submenu ? openGrid === index : undefined}
        onPointerEnter={(event) => {
          // A submenu opens on hover, as desktop menus do; a colour grid waits for a click.
          if (window.matchMedia("(max-width: 600px), (hover: none)").matches) return;
          if (item.submenu && !item.disabled) aim.enter(event, () => openGridAt(index));
          else if (openGrid != null && flat[openGrid]?.submenu) aim.enter(event, () => setOpenGrid(null));
        }}
        onClick={() => run(item, index)}
      >
        {!paired && <span className="context-menu-icon" aria-hidden="true">
          {item.checked ? <Icon name="check" size={16} /> : item.icon && <Icon name={item.icon} size={16} />}
        </span>}
        <span className="context-menu-label">{item.visibleLabel ?? item.label}</span>
        {item.shortcut ? (
          <span className="context-menu-key" aria-hidden="true">
            {item.shortcut}
          </span>
        ) : item.grid || item.submenu ? (
          <span className="context-menu-icon" aria-hidden="true">
            <Icon name="chevron-right" size={16} />
          </span>
        ) : null}
      </button>
    );
  };
  const submenuAnchor =
    gridItem?.submenu && openGrid != null
      ? ref.current?.querySelector<HTMLElement>(`[data-row="${openGrid}"]`) ?? null
      : null;

  return (
    <>
      <div
        ref={ref}
        className="context-menu"
        style={{
          left: (placement ?? { left: state.x, top: state.y }).left,
          top: (placement ?? { left: state.x, top: state.y }).top,
          // Hidden for the one frame before the measurement lands, so the menu never
          // flashes at a position it is about to leave.
          visibility: placement ? undefined : "hidden",
        }}
        role="menu"
        // A press on a disabled icon or on the title keeps focus in the menu, so Escape and
        // the arrows still work.
        tabIndex={-1}
        aria-label={state.title}
        aria-describedby={state.note ? noteId : undefined}
        data-has-child={gridItem ? "" : undefined}
        onKeyDown={onMenuKey}
        onPointerMove={(event) => aim.move(event, 1)}
        onPointerLeave={aim.cancel}
      >
        <div className="context-menu-title" role="presentation">
          {state.title}
        </div>
        {state.note && (
          <p className="context-menu-note" id={noteId} role="note">
            <Icon name={state.noteIcon ?? "lock"} size={16} />
            {state.note}
          </p>
        )}
        {state.groups.map((group, groupIndex) => (
          <div className="context-menu-group" key={groupIndex} role="presentation">
            {group.map((item, index) => {
              if (group[index - 1]?.pairedWithNext) return null;
              const next = group[index + 1];
              if (item.pairedWithNext && next) {
                return <div key={index} className="rm-menu-pair" role="presentation">
                  {renderItem(item, true)}
                  <span aria-hidden="true">·</span>
                  {renderItem(next, true)}
                </div>;
              }
              return renderItem(item);
            })}
          </div>
        ))}
      </div>
      {gridItem?.submenu && submenuAnchor && (
        // A wrapper the outside-click check can ask "is it mine?" (display: contents).
        <div ref={gridRef} className="context-menu-sub-host">
          <ContextSubmenu key={openGrid} item={gridItem} anchor={submenuAnchor} aim={aim} onDone={onClose} onBack={closeGrid} />
        </div>
      )}
      {gridItem?.grid && (
        <div
          ref={gridRef}
          className="context-menu context-menu-grid"
          style={{
            left: (gridPlacement ?? { left: 0, top: 0 }).left,
            top: (gridPlacement ?? { left: 0, top: 0 }).top,
            visibility: gridPlacement ? undefined : "hidden",
          }}
          role="menu"
          tabIndex={-1}
          aria-label={gridItem.grid.title}
          onKeyDown={onGridKey}
        >
          <div className="context-menu-title" role="presentation">
            <IconButton className="context-menu-back" variant="ghost" size="compact"
              icon="chevron-right" label={t("menu.backToParent")} onClick={closeGrid} />
            {gridItem.grid.title}
          </div>
          {gridItem.grid.layout === "list" ? (
            <div className="context-menu-group" role="presentation">
              {gridItem.grid.choices.map((choice) => {
                const checked = choice.value.toLowerCase() === gridItem.grid!.current;
                return (
                  <button
                    key={choice.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={checked}
                    tabIndex={-1}
                    className="context-menu-item"
                    onClick={() => {
                      gridItem.grid!.pick(choice.value);
                      onClose();
                    }}
                  >
                    <span className="context-menu-icon" aria-hidden="true">
                      {checked && <Icon name="check" size={16} />}
                    </span>
                    <span className="context-menu-label">{choice.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
          <div className="context-menu-swatch-grid" role="presentation">
            {gridItem.grid.choices.map((choice) => (
              <button
                key={choice.value}
                type="button"
                role="menuitemradio"
                aria-checked={choice.value.toLowerCase() === gridItem.grid!.current}
                aria-label={choice.label}
                title={choice.label}
                tabIndex={-1}
                className="context-menu-swatch"
                // Data, not a style literal: the colour is the palette value being offered.
                style={{ background: choice.value }}
                onClick={() => {
                  gridItem.grid!.pick(choice.value);
                  onClose();
                }}
              />
            ))}
          </div>
          )}
          {gridItem.grid.reset && (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={gridItem.grid.reset.active}
              tabIndex={-1}
              className="context-menu-item context-menu-grid-reset"
              onClick={() => {
                gridItem.grid!.reset!.pick();
                onClose();
              }}
            >
              <span className="context-menu-icon" aria-hidden="true">
                <Icon name="check" size={16} />
              </span>
              <span className="context-menu-label">{gridItem.grid.reset.label}</span>
            </button>
          )}
        </div>
      )}
    </>
  );
}
