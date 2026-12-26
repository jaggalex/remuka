import { Children, Fragment, forwardRef, isValidElement, useCallback, type CSSProperties, type ReactNode } from "react";
import type { BarContext, BarControlId } from "../selection-ui/barControls";
import { barOrder } from "../selection-ui/menus";
import { useClearOfObject, type BarPlacement } from "./barSpot";

export function BarControl({ children }: { id: BarControlId; children: ReactNode }) {
  return <>{children}</>;
}

/** Order toolbar slots from menus.json. Optional controls are absent when their target cannot use them. */
export function barContent(context: BarContext, children: ReactNode): ReactNode {
  const slots = new Map<BarControlId, ReactNode>();
  const leading: ReactNode[] = [];
  const content = isValidElement<{ children: ReactNode }>(children) && children.type === Fragment
    ? children.props.children
    : children;
  for (const child of Children.toArray(content)) {
    if (isValidElement<{ id: BarControlId }>(child) && child.type === BarControl) slots.set(child.props.id, child);
    else leading.push(child);
  }
  return [...leading, ...barOrder(context).map((id) => slots.get(id))];
}

export interface ObjectBarProps {
  /** Where the bar goes, already clamped to the canvas by `useFloatingBars`. */
  placement: BarPlacement;
  /** What this toolbar is, in words; the caller resolves the i18n key. */
  label: string;
  /** Extra surface class, so one bar can widen the shared frame (`connector-bar`). */
  className?: string;
  bar?: BarContext;
  children: ReactNode;
}

/**
 * The frame every floating object bar is drawn in.
 *
 * A bar sits on the overlay, not in the sidebar, because it holds properties of the
 * thing you are looking at (ADR-027). What it shows differs per object and lives in the
 * panel next to this file; what does not differ is the frame, the placement already
 * clamped to the canvas, and the one rule that keeps the caret in the note while a
 * property button is pressed (ADR-120, ADR-124).
 *
 * No domain logic here on purpose: this file must not learn about notes, shapes or lines.
 */
export const ObjectBar = forwardRef<HTMLDivElement, ObjectBarProps>(function ObjectBar(
  { placement, label, className, bar, children },
  ref,
) {
  const clear = useClearOfObject(placement.about);
  const attach = useCallback((node: HTMLDivElement | null) => {
    clear(node);
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [clear, ref]);
  return (
    <div
      ref={attach}
      className={className ? `sticky-bar ${className}` : "sticky-bar"}
      role="toolbar"
      aria-label={label}
      style={{
        "--object-anchor-left": `${placement.left}px`,
        "--object-anchor-top": `${placement.top}px`,
      } as CSSProperties}
      // The caret must not leave the note when a property button is pressed.
      onPointerDown={(event) => event.preventDefault()}
    >
      {bar ? barContent(bar, children) : children}
    </div>
  );
});
