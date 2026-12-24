import { useEffect, useMemo, useRef, useState } from "react";
import type { Vec2 } from "@remo/model";
import { SAFARI_GESTURES, trackSafariPinch } from "./safariPinch";
import { spanFactor } from "./touchPoints";
import { useTouchPinch } from "./useTouchPinch";

/** The picture in the viewer: its scale and how far its middle is from the stage's. */
export interface PictureView extends Vec2 {
  scale: number;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** Scale the picture and carry the point that was at `from` to `to`, both from the stage's middle. */
export function pictureStep(view: PictureView, factor: number, from: Vec2, to: Vec2 = from): PictureView {
  const scale = clampScale(view.scale * factor);
  const grown = scale / view.scale;
  return { scale, x: to.x - grown * (from.x - view.x), y: to.y - grown * (from.y - view.y) };
}

function fromMiddle(stage: HTMLElement, point: Vec2): Vec2 {
  const box = stage.getBoundingClientRect();
  return { x: point.x - box.left - box.width / 2, y: point.y - box.top - box.height / 2 };
}

/** Zoom and pan of the picture viewer: a mouse, a trackpad, one finger and two (ADR-360). */
export function usePictureView(open: boolean) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<PictureView>({ scale: 1, x: 0, y: 0 });
  /** A drag is one gesture across many renders, so its last point lives in a ref. */
  const drag = useRef<Vec2 | null>(null);

  // The stage is a surface of its own: two fingers here never reach the board behind it.
  useTouchPinch(stageRef, (before, after) => {
    const stage = stageRef.current!;
    const [from, to, factor] = [fromMiddle(stage, before), fromMiddle(stage, after), spanFactor(before, after)];
    setView((now) => pictureStep(now, factor, from, to));
  }, open);

  useEffect(() => {
    const stage = stageRef.current;
    if (!open || !stage) return;
    const pinch = trackSafariPinch((event, factor) => {
      const at = fromMiddle(stage, { x: event.clientX, y: event.clientY });
      setView((now) => pictureStep(now, factor, at));
    });
    const onGesture = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      pinch.handle(event);
    };
    for (const type of SAFARI_GESTURES) stage.addEventListener(type, onGesture);
    return () => {
      for (const type of SAFARI_GESTURES) stage.removeEventListener(type, onGesture);
      pinch.dispose();
    };
  }, [open]);

  const handlers = useMemo(() => ({
    onWheel: (event: React.WheelEvent) => {
      const factor = Math.exp(-event.deltaY * 0.002);
      setView((now) => ({ ...now, scale: clampScale(now.scale * factor) }));
    },
    onPointerDown: (event: React.PointerEvent) => {
      drag.current = { x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: React.PointerEvent) => {
      const last = drag.current;
      if (!last) return;
      const [dx, dy] = [event.clientX - last.x, event.clientY - last.y];
      drag.current = { x: event.clientX, y: event.clientY };
      setView((now) => ({ ...now, x: now.x + dx, y: now.y + dy }));
    },
    onPointerUp: () => {
      drag.current = null;
    },
    onPointerCancel: () => {
      drag.current = null;
    },
  }), []);

  return { stageRef, view, setView, handlers };
}
