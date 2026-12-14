import { type Camera, worldToScreen } from "@remo/canvas";
import type { Vec2 } from "@remo/model";
import type { TourAccent } from "../tourTypes";
import type { Viewport } from "./geometry";

/** Give the connector stroke a clear corridor through the dimmed / blurred layer. */
function corridor(points: Vec2[]) {
  function side(width: number) {
    return points.map(({x,y}, i) => {
      const a = points[Math.max(0, i - 1)]!, b = points[Math.min(points.length - 1, i + 1)]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return {x: x + width * (a.y - b.y) / length, y: y + width * (b.x - a.x) / length};
    });
  }
  return [...side(10), ...side(-10).reverse()];
}

interface Props {
  accent: TourAccent;
  geometry: { points: Vec2[]; line: boolean };
  camera: Camera;
  viewport: Viewport;
  flying: boolean;
}

export function blurAvailable() {
  return CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
}

export function TourEffect({ accent, geometry, camera, viewport, flying }: Props) {
  const screen = { ...viewport, x: 0, y: 0 };
  const points = geometry.points.map(point => worldToScreen(camera, screen, point));
  const boundary = geometry.line ? corridor(points) : points;
  const path = boundary.map(({x,y}) => x + "px " + y + "px");
  const clipPath = "polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0," + [...path, path[0]].join(",") + ")";
  const shade = accent.effect === "dim" || accent.effect === "blur";
  return (
    <div className="rm-tour-effect" data-effect={accent.effect} aria-hidden="true">
      {shade && <div className="rm-tour-shade" style={{clipPath}}
        data-blur={accent.effect === "blur" && !flying && blurAvailable()} />}
      <svg>
        <polygon points={boundary.map(({x, y}) => x + "," + y).join(" ")} />
      </svg>
    </div>
  );
}
