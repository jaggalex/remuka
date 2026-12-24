import { useI18n } from "./i18n";

/** The floored size beside the pointer while a resize is stopped at a minimum (ADR-211). */
export function ResizeLimitTag({ limit, cursor, viewport }: {
  limit: { width: number; height: number } | null;
  cursor: { x: number; y: number } | null;
  viewport: { width: number };
}) {
  const { t } = useI18n();
  if (!limit || !cursor) return null;
  return (
    <div
      className={`canvas-limit${cursor.x > viewport.width - 220 ? " canvas-limit--flip" : ""}`}
      aria-hidden="true"
      style={{ left: cursor.x, top: cursor.y }}
    >
      {t("canvas.resize.limitPx", { size: Math.round(Math.min(limit.width, limit.height)) })}
    </div>
  );
}
