import { useEffect, useRef, useState } from "react";
import { useDismiss } from "./useDismiss";

/**
 * A popover that closes the way people expect.
 *
 * Three toolbars had grown their own copy of this: a boolean or union state, a ref for
 * the panel, a window listener for the click outside and another for Escape, plus a
 * "reset when the target changes" effect. The copies were the same twelve lines with
 * different variable names — and one of them had already lost the Escape handler.
 *
 * `resetKey` closes the popover when the thing it belongs to changes (a different note,
 * a different line), which is what all three wanted.
 */
export function usePopover<T = boolean>(resetKey?: unknown) {
  const [open, setOpen] = useState<T | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(null);
  }, [resetKey]);

  useDismiss({
    open: Boolean(open),
    inside: (target) => !ref.current || ref.current.contains(target),
    onClose: () => setOpen(null),
    escape: true,
  });

  return { open, setOpen, ref };
}
