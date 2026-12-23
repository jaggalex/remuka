import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { Menu } from "@remo/ui";
import { placeMenu } from "./selection-ui/placement";
import { useDismiss } from "./useDismiss";

/**
 * A menu of a button that lives inside something that clips or moves: a scrolling panel, a
 * badge on the board (ADR-359).
 *
 * It is drawn above the page, under its button or over it when the room below is short,
 * and scrolls inside itself when it is taller than the window. Focus goes to the first row
 * and comes back to the button.
 */
export function AnchoredMenu({ anchor, align, onClose, ...menu }: ComponentProps<typeof Menu> & {
  anchor: HTMLElement;
  align?: "start" | "end";
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const surface = host.current?.firstElementChild;
      if (!surface) return;
      setAt(placeMenu(
        anchor.getBoundingClientRect(),
        surface.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        "vertical",
        4,
        align,
      ));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, align]);

  const placed = at !== null;
  useLayoutEffect(() => {
    // A hidden row cannot take focus, so this waits for the measurement.
    if (placed) host.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [placed]);

  useEffect(() => () => {
    // The menu is already gone here: focus that was in it has fallen to the page.
    if (document.activeElement === document.body) anchor.focus();
  }, [anchor]);

  useDismiss({
    open: true,
    inside: (target) => Boolean(host.current?.contains(target)) || anchor.contains(target),
    onClose,
    onWheel: true,
    escape: true,
  });

  return createPortal(
    <div
      ref={host}
      className="anchored-menu"
      style={at ?? { left: 0, top: 0, visibility: "hidden" }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        // The menu stands at the end of the page, away from its button. Tab leaves from the
        // button, so it goes on to what follows it there.
        anchor.focus();
        onClose();
      }}
    >
      <Menu {...menu} onClose={onClose} />
    </div>,
    document.body,
  );
}
