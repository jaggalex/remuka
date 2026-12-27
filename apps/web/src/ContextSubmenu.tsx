import { useLayoutEffect, useRef, useState } from "react";
import { Icon, IconButton } from "@remo/ui";
import { InlinePalette, MenuStepControl, type MenuItem } from "./ContextMenu";
import { useI18n } from "./i18n";
import { placeSubmenu } from "./selection-ui/placement";
import type { SubmenuAim } from "./useSubmenuAim";

/**
 * A submenu of command rows beside the row that opened it (ADR-322 §3, T322 C).
 *
 * It can open one more submenu of its own — two levels at most, which `menus.json` is
 * checked against. Value choices render as radio rows. Up and down move, right or Enter
 * opens, left or Escape goes back one level and
 * returns focus to the opening row, Tab leaves the whole menu.
 *
 * The next level is drawn beside this panel, never inside it: a panel scrolls and is
 * animated, and either of the two clips and re-bases a fixed child (ADR-359).
 */
export function ContextSubmenu({
  item,
  anchor,
  openers = [],
  aim,
  onDone,
  onBack,
}: {
  item: MenuItem;
  /** The row that opened this level; the panel sits beside it and returns focus to it. */
  anchor: HTMLElement;
  /** The rows that opened the levels above, the outermost first; none of them is covered. */
  openers?: readonly HTMLElement[];
  /** The hover rule shared by every level of this menu. */
  aim: SubmenuAim;
  /** A row ran, or Tab was pressed: the whole menu closes. */
  onDone: () => void;
  /** Left or Escape: this level closes and focus returns to `anchor`. */
  onBack: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const [open, setOpen] = useState<{ item: MenuItem; anchor: HTMLElement } | null>(null);
  const rows = item.submenu?.groups ?? [];
  /** The menu itself is level 1. */
  const level = openers.length + 2;
  const levels = rows.flat().some((row) => row.submenu) ? 2 : 1;

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    setPlacement(placeSubmenu(
      [...openers, anchor].map((element) => element.getBoundingClientRect()),
      node.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      4,
      levels,
    ));
    // The openers are the ancestors of `anchor`: they cannot change while it stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, levels]);

  useLayoutEffect(() => {
    aim.panel(level, ref.current);
    return () => aim.panel(level, null);
  }, [aim, level]);

  // Focus moves in once, when the panel lands; coming back from a deeper level leaves it
  // on the row that opened that level (`back` below).
  useLayoutEffect(() => {
    if (!placement || ref.current?.contains(document.activeElement)) return;
    const selected = ref.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]');
    const first = ref.current?.querySelector<HTMLElement>(
      '[role^="menuitem"]:not([aria-disabled="true"])',
    );
    (selected ?? first)?.focus();
  }, [placement]);

  const back = () => {
    onBack();
    anchor.focus();
    if (document.activeElement !== anchor) requestAnimationFrame(() => anchor.focus());
  };

  const enter = (row: MenuItem, element: HTMLElement) => {
    if (row.disabled) return;
    if (row.submenu) {
      setOpen({ item: row, anchor: element });
      return;
    }
    row.action?.();
    onDone();
  };

  const onKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (open) return;
    const list = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])
      .filter((element) => element.closest('[role="menu"]') === ref.current &&
        (element === document.activeElement || element.getAttribute("aria-disabled") !== "true"));
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(at + step + list.length) % list.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      (event.key === "Home" ? list[0] : list.at(-1))?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      back();
    } else if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onDone();
    } else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
      const target = event.target as HTMLElement;
      const index = Number(target.dataset.subrow);
      const row = rows.flat()[index];
      if (row && (event.key !== "ArrowRight" || row.submenu)) {
        event.preventDefault();
        event.stopPropagation();
        enter(row, target);
      }
    }
  };

  let index = -1;
  return (
    <>
    <div
      ref={ref}
      className="context-menu context-menu-sub"
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement ? undefined : "hidden",
      }}
      role="menu"
      tabIndex={-1}
      aria-label={item.label}
      data-has-child={open ? "" : undefined}
      onKeyDown={onKey}
      onPointerMove={(event) => aim.move(event, level)}
      onPointerLeave={aim.cancel}
    >
      <div className="context-menu-subheading">
        <IconButton className="context-menu-back" variant="ghost" size="compact"
          icon="chevron-right" label={t("menu.backToParent")} onClick={back} />
        <span>{item.label}</span>
      </div>
      {rows.map((group, groupIndex) => (
        <div className="context-menu-group" key={groupIndex} role="presentation">
          {group.map((row) => {
            index += 1;
            const at = index;
            if (row.stepper) return <MenuStepControl key={at} item={row} control={row.stepper} />;
            if (row.grid?.inline) return <InlinePalette key={at} grid={row.grid} disabled={row.disabled} />;
            return (
              <button
                key={`${at}-${row.label}`}
                type="button"
                role={row.checkRole ?? (row.checked === undefined ? "menuitem" : "menuitemradio")}
                data-subrow={at}
                data-command={row.commandId}
                tabIndex={-1}
                className={row.danger ? "context-menu-item danger" : "context-menu-item"}
                aria-disabled={row.disabled || undefined}
                title={row.reason}
                aria-checked={row.checked}
                aria-keyshortcuts={row.keyShortcuts}
                aria-haspopup={row.submenu ? "menu" : undefined}
                aria-expanded={row.submenu ? open?.item === row : undefined}
                onPointerEnter={(event) => {
                  if (window.matchMedia("(max-width: 600px), (hover: none)").matches) return;
                  const element = event.currentTarget;
                  aim.enter(event, () =>
                    setOpen(row.submenu && !row.disabled ? { item: row, anchor: element } : null));
                }}
                onClick={(event) => enter(row, event.currentTarget)}
              >
                <span className="context-menu-icon" aria-hidden="true">
                  {row.checked ? <Icon name="check" size={16} /> : row.icon && <Icon name={row.icon} size={16} />}
                </span>
                <span className="context-menu-label">{row.label}</span>
                {row.shortcut ? (
                  <span className="context-menu-key" aria-hidden="true">
                    {row.shortcut}
                  </span>
                ) : row.submenu ? (
                  <span className="context-menu-icon" aria-hidden="true">
                    <Icon name="chevron-right" size={16} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ))}
    </div>
    {open && (
      <ContextSubmenu key={open.item.label} item={open.item} anchor={open.anchor} openers={[...openers, anchor]}
        aim={aim} onDone={onDone} onBack={() => setOpen(null)} />
    )}
    </>
  );
}
