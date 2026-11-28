import { useEffect, useRef } from "react";
import { rotatedBounds, type Widget } from "@remo/model";
import type { Camera } from "@remo/canvas";
import { useI18n } from "./i18n";
import { useNotices } from "./notices";

/**
 * The viewer's quiet message when a section's side changes out of view (ADR-320).
 *
 * The canvas already shows the final side; this only tells a person who cannot see the
 * section that it changed, and offers one explicit action. The toast uses the product's
 * `presence` kind: people icon, info tone, ten seconds, «Перейти».
 */
export function useAnswersAttention({
  answersVisible,
  synced,
  camera,
  viewport,
  widgets,
  onGoToSection,
}: {
  answersVisible: readonly string[];
  synced: boolean;
  camera: Camera;
  viewport: { width: number; height: number };
  widgets: Widget[];
  onGoToSection: (frameId: string) => void;
}) {
  const { t } = useI18n();
  const { notify } = useNotices();
  const previous = useRef<readonly string[] | null>(null);
  const latest = useRef({ answersVisible, camera, viewport, widgets });
  latest.current = { answersVisible, camera, viewport, widgets };

  useEffect(() => {
    const before = previous.current;
    previous.current = answersVisible;
    if (!synced || before === null) return;

    const added = answersVisible.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !answersVisible.includes(id));
    for (const [ids, shown] of [
      [added, true] as const,
      [removed, false] as const,
    ]) {
      for (const id of ids) {
        const state = latest.current;
        const frame = state.widgets.find((widget) => widget.id === id && widget.type === "frame");
        if (!frame) continue;
        const box = rotatedBounds(frame);
        const left = (box.x - state.camera.x) * state.camera.zoom + state.viewport.width / 2;
        const top = (box.y - state.camera.y) * state.camera.zoom + state.viewport.height / 2;
        const onScreen =
          left < state.viewport.width &&
          left + box.width * state.camera.zoom > 0 &&
          top < state.viewport.height &&
          top + box.height * state.camera.zoom > 0;
        if (onScreen) continue;
        const name = frame.title?.trim() || t("section.title.placeholder");
        notify("presence", {
          id: `answers-${id}`,
          body: t(shown ? "section.answersShownIn" : "section.answersHiddenIn", { name }),
          action: {
            label: t("section.goThere"),
            onClick: () => onGoToSection(id),
          },
        });
      }
    }
  }, [answersVisible, notify, onGoToSection, synced, t]);
}
