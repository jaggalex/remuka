import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { pageEnlarged } from "../pageZoom";
import type { Box } from "../vote/chipPlacement";
import { edgeLayout, type EdgeLayout } from "./edgeLayout";
import { watchStrayClicks } from "./strayClick";

/**
 * The one register of what stands along the edges of the canvas (ADR-366).
 *
 * A layer says that it is there (`useEdge`), the register measures it, and `edgeLayout`
 * decides the places. On a small or a touch screen the places go to CSS as `--edge-*` on
 * the workspace, under `data-edges`; a wide screen with a mouse keeps the places its
 * stylesheets always had. New objects and vote counters read the same answer from here.
 */
export type EdgeKind = "rail" | "hud" | "sheet" | "plate" | "panel";

export interface CanvasEdges {
  /** The register places the layers: a narrow window or a finger. */
  compact: boolean;
  /** The properties panel stands under the canvas or beside it on a small screen. */
  panelOpen: boolean;
  surface: { width: number; height: number };
  layout: EdgeLayout;
  /** Zoom panel, voting line and sheet where they stand now, in canvas pixels. */
  covers: readonly Box[];
}

/** The width under which every layer is a phone layer (`responsive.css`). */
export const NARROW_WIDTH = 900;

const nothing: CanvasEdges = {
  compact: false,
  panelOpen: false,
  surface: { width: 0, height: 0 },
  layout: edgeLayout({
    surface: { width: 0, height: 0 }, visible: { top: 0, bottom: 0 },
    rail: null, hud: null, sheet: null, plate: null,
  }),
  covers: [],
};

const layers = new Map<EdgeKind, Set<HTMLElement>>();
const listeners = new Set<() => void>();
let surface: HTMLElement | null = null;
let current = nothing;
let observer: ResizeObserver | null = null;
/** A sheet that steps to the other edge keeps its size, and a `ResizeObserver` is silent. */
let moves: MutationObserver | null = null;
let frame = 0;

const shown = (kind: EdgeKind) =>
  [...(layers.get(kind) ?? [])].find((element) => element.getClientRects().length > 0) ?? null;

/**
 * The rail with every tool shown, whatever height it was given. Counted from the buttons and
 * not from `scrollHeight`, which an open flyout would stretch.
 */
function railSize(element: HTMLElement) {
  const list = element.querySelector<HTMLElement>(".tool-rail-tools");
  const [first, last, end] = [list?.firstElementChild, list?.lastElementChild, element.lastElementChild];
  if (!list || !first || !last || !end) return { width: element.offsetWidth, height: element.offsetHeight };
  const tools = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
  const history = end.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
  const style = getComputedStyle(element);
  const frame = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
    .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
  return { width: element.offsetWidth, height: tools + history + frame };
}

/** A plate as wide as one line of its words, not as the place it was squeezed into. */
function plateSize(element: HTMLElement) {
  const before = element.style.cssText;
  element.style.width = "max-content";
  element.style.whiteSpace = "nowrap";
  element.style.right = "auto";
  const width = Math.ceil(element.getBoundingClientRect().width);
  element.style.cssText = before;
  return { width, height: element.offsetHeight };
}

function visiblePart(box: DOMRect) {
  const view = window.visualViewport;
  // An enlarged page is not a keyboard: the browser's own zoom moves everything together.
  if (!view || pageEnlarged()) return { top: 0, bottom: box.height };
  return {
    top: Math.max(0, view.offsetTop - box.top),
    bottom: Math.min(box.height, view.offsetTop + view.height - box.top),
  };
}

function measure() {
  frame = 0;
  if (!surface) return;
  const box = surface.getBoundingClientRect();
  if (box.width < 2 || box.height < 2) return;
  const compact = window.innerWidth <= NARROW_WIDTH || Boolean(window.matchMedia?.("(pointer: coarse)").matches);
  const [rail, hud, sheet, plate, panel] = (["rail", "hud", "sheet", "plate", "panel"] as const).map(shown);
  const inside = (element: HTMLElement): Box => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height };
  };
  const sheetBox = sheet ? inside(sheet) : null;
  const layout = edgeLayout({
    surface: { width: box.width, height: box.height },
    visible: visiblePart(box),
    rail: rail ? railSize(rail) : null,
    hud: hud ? { width: hud.offsetWidth, height: hud.offsetHeight } : null,
    sheet: sheetBox ? { left: sheetBox.x, right: sheetBox.x + sheetBox.width, top: sheetBox.y, height: sheetBox.height } : null,
    plate: plate ? plateSize(plate) : null,
  });

  const host = surface.parentElement;
  if (host) {
    if (compact) {
      host.dataset.edges = layout.rail.scrolls ? "scroll" : "fit";
      host.style.setProperty("--edge-rail-top", `${layout.rail.top}px`);
      host.style.setProperty("--edge-rail-height", `${layout.rail.maxHeight}px`);
      host.style.setProperty("--edge-hud-left", `${layout.hud.left}px`);
      host.style.setProperty("--edge-hud-bottom", `${layout.hud.bottom}px`);
      host.style.setProperty("--edge-plate-left", `${layout.plate.left}px`);
      host.style.setProperty("--edge-plate-bottom", `${layout.plate.bottom}px`);
    } else {
      delete host.dataset.edges;
    }
  }

  stepAside();
  const next: CanvasEdges = {
    compact,
    panelOpen: compact && Boolean(panel),
    surface: { width: box.width, height: box.height },
    layout,
    // Read after the places are set: this is where the layers stand from now on.
    // The hint is not among them: it hides itself when it would lie on the selected object.
    covers: [hud, plate?.matches(".canvas-hint") ? null : plate, sheet]
      .filter((element): element is HTMLElement => Boolean(element)).map(inside),
  };
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of listeners) listener();
}

/** The second tap of a double tap comes within this time: iOS waits 350 ms, Android 300. */
const DOUBLE_TAP_MS = 350;
/** Where the canvas was last pressed, while a second tap may still come there. */
let tapped: { x: number; y: number } | null = null;
let forget = 0;

/**
 * A layer that has just come under the finger or the mouse stays unseen until a second tap is no longer
 * expected: that tap belongs to the note. A layer anywhere else shows at once.
 */
function stepAside() {
  for (const element of [...layers.values()].flatMap((set) => [...set])) {
    const box = element.getBoundingClientRect();
    const under = tapped && tapped.x >= box.left && tapped.x <= box.right && tapped.y >= box.top && tapped.y <= box.bottom;
    if (under) element.dataset.underTap = "";
    else delete element.dataset.underTap;
  }
}
const noSecondTap = () => {
  window.clearTimeout(forget);
  tapped = null;
  stepAside();
};

/** The click of a tap follows `pointerup` within this time; a drag never sends one. */
const CLICK_MS = 100;
/** Fingers on the screen, and the pause before a lifted one has clicked. */
let held = false;
let release = 0;

const schedule = () => {
  // The first placement never waits: there is nothing under a finger yet.
  if (held && current !== nothing) return;
  frame ||= requestAnimationFrame(measure);
};

/**
 * Selecting a note brings the sheet, and the zoom panel steps up over it. Under a finger that
 * is still down it would get the click of that same tap, so the layers wait for the click.
 */
const hold = (event: PointerEvent) => {
  if ((event.target as Element | null)?.closest?.(".layer")) {
    window.clearTimeout(forget);
    tapped = { x: event.clientX, y: event.clientY };
  } else if (tapped) noSecondTap();
  if (event.pointerType === "mouse") return;
  window.clearTimeout(release);
  held = true;
};
const letGo = () => {
  window.clearTimeout(forget);
  if (tapped) forget = window.setTimeout(noSecondTap, DOUBLE_TAP_MS);
  if (!held) return;
  window.clearTimeout(release);
  release = window.setTimeout(clicked, CLICK_MS);
};
/** The tap is over: the next one must find the layers where they belong. */
const clicked = () => {
  if (!held) return;
  window.clearTimeout(release);
  held = false;
  schedule();
};

function watch(element: HTMLElement) {
  observer ??= new ResizeObserver(schedule);
  observer.observe(element);
  schedule();
}

export const canvasEdges = {
  get: (): CanvasEdges => current,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useCanvasEdges(): CanvasEdges {
  return useSyncExternalStore(canvasEdges.subscribe, canvasEdges.get, canvasEdges.get);
}

/** The canvas area the layers stand on. One room, one surface. */
export function useEdgeSurface(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    surface = element;
    watch(element);
    const view = window.visualViewport;
    const forgetClicks = watchStrayClicks();
    window.addEventListener("resize", schedule);
    window.addEventListener("pointerdown", hold, true);
    window.addEventListener("pointerup", letGo, true);
    window.addEventListener("pointercancel", letGo, true);
    window.addEventListener("click", clicked, true);
    view?.addEventListener("resize", schedule);
    view?.addEventListener("scroll", schedule);
    return () => {
      observer?.unobserve(element);
      forgetClicks();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("pointerdown", hold, true);
      window.removeEventListener("pointerup", letGo, true);
      window.removeEventListener("pointercancel", letGo, true);
      window.removeEventListener("click", clicked, true);
      window.clearTimeout(release);
      held = false;
      noSecondTap();
      view?.removeEventListener("resize", schedule);
      view?.removeEventListener("scroll", schedule);
      if (surface === element) surface = null;
      current = nothing;
    };
  }, [ref]);
}

/**
 * Tell the register that this element stands on an edge.
 *
 * `display: contents` hosts stand for their first child: a design-system control takes no
 * ref of its own (the same way `useWindowClamp` finds its window).
 */
export function useEdge(kind: EdgeKind): (node: HTMLElement | null) => void {
  const known = useRef<HTMLElement | null>(null);
  return useCallback((node: HTMLElement | null) => {
    const set = layers.get(kind) ?? new Set();
    layers.set(kind, set);
    if (known.current) {
      set.delete(known.current);
      observer?.unobserve(known.current);
      known.current = null;
      schedule();
    }
    const element = node?.dataset.edge === "inside" ? (node.firstElementChild as HTMLElement | null) : node;
    if (!element) return;
    known.current = element;
    set.add(element);
    stepAside();
    watch(element);
    // Only the sheet: the register itself writes the style of a plate while it measures.
    if (kind === "sheet") {
      moves ??= new MutationObserver(schedule);
      moves.disconnect();
      for (const sheet of set) moves.observe(sheet, { attributes: true, attributeFilter: ["style", "class"] });
    }
  }, [kind]);
}
