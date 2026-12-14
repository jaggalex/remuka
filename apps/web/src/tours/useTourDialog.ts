import { useLayoutEffect, useRef, useState } from "react";

// The room may start below an installation banner. Measure the actual canvas.
export function useTourDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [footer, setFooter] = useState(0);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const place = () => {
      const area = node.closest(".canvas-wrap")?.getBoundingClientRect();
      if (!area) return;
      Object.assign(node.style, {
        left: area.left + "px",
        top: area.top + "px",
        width: area.width + "px",
        height: area.height + "px",
      });
    };
    place();
    node.showModal();
    const measure = () => {
      place();
      setFooter(node.getBoundingClientRect().bottom - controls.current!.getBoundingClientRect().top);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls.current!);
    observer.observe(node.closest(".canvas-wrap") ?? node);
    return () => {
      observer.disconnect();
      node.close();
    };
  }, []);

  return { dialog, controls, footer };
}
