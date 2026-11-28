import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@remo/ui";
import type { MenuItem } from "./ContextMenu";

/**
 * A submenu of command rows beside the row that opened it (ADR-322 §3, T322 C).
 *
 * It can open one more submenu of its own — two levels at most, which `menus.json` is
 * checked against. Value choices render as radio rows. Up and down move, right or Enter
 * opens, left or Escape goes back one level and
 * returns focus to the opening row, Tab leaves the whole menu.
 */
export function ContextSubmenu({
  item,
  anchor,
  onDone,
  onBack,
}: {
  item: MenuItem;
  /** The row that opened this level; the panel sits beside it and returns focus to it. */
  anchor: HTMLElement;
  /** A row ran, or Tab was pressed: the whole menu closes. */
  onDone: () => void;
  /** Left or Escape: this level closes and focus returns to `anchor`. */
  onBack: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const [open, setOpen] = useState<{ item: MenuItem; anchor: HTMLElement } | null>(null);
  const rows = item.submenu?.groups ?? [];

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const box = anchor.getBoundingClientRect();
    const { width, height } = node.getBoundingClientRect();
    const margin = 8;
    let left = box.right + 4;
    if (left + width > window.innerWidth - margin) left = box.left - width - 4;
    const top = Math.min(Math.max(margin, box.top - 6), window.innerHeight - height - margin);
    setPlacement({ left: Math.max(margin, left), top });
  }, [anchor]);

  // Focus moves in once, when the panel lands; coming back from a deeper level leaves it
  // on the row that opened that level (`back` below).
  useEffect(() => {
    if (!placement) return;
    const selected = ref.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]');
    const first = ref.current?.querySelector<HTMLElement>(
      ':is([role="menuitem"], [role="menuitemradio"]):not([aria-disabled="true"])',
    );
    (selected ?? first)?.focus();
  }, [placement]);

  const back = () => {
    onBack();
    anchor.focus();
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
    const list = Array.from(ref.current?.querySelectorAll<HTMLElement>(
      ':scope > div > :is([role="menuitem"], [role="menuitemradio"])',
    ) ?? []);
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
      event.preventDefault();
      event.stopPropagation();
      const target = event.target as HTMLElement;
      const index = Number(target.dataset.subrow);
      const row = rows.flat()[index];
      if (row && (event.key !== "ArrowRight" || row.submenu)) enter(row, target);
    }
  };

  let index = -1;
  return (
    <div
      ref={ref}
      className="context-menu context-menu-sub"
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement ? undefined : "hidden",
      }}
      role="menu"
      aria-label={item.label}
      onKeyDown={onKey}
    >
      {rows.map((group, groupIndex) => (
        <div className="context-menu-group" key={groupIndex} role="presentation">
          {group.map((row) => {
            index += 1;
            const at = index;
            return (
              <button
                key={`${at}-${row.label}`}
                type="button"
                role={row.checked === undefined ? "menuitem" : "menuitemradio"}
                data-subrow={at}
                data-command={row.commandId}
                tabIndex={-1}
                className={row.danger ? "context-menu-item danger" : "context-menu-item"}
                aria-disabled={row.disabled || undefined}
                aria-checked={row.checked}
                aria-haspopup={row.submenu ? "menu" : undefined}
                aria-expanded={row.submenu ? open?.item === row : undefined}
                onPointerEnter={(event) => {
                  if (row.submenu && !row.disabled) setOpen({ item: row, anchor: event.currentTarget });
                  else if (open) setOpen(null);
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
      {open && (
        <ContextSubmenu item={open.item} anchor={open.anchor} onDone={onDone} onBack={() => setOpen(null)} />
      )}
    </div>
  );
}
