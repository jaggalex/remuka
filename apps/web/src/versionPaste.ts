import { useCallback } from "react";
import type { BoardDocument } from "@remo/doc";
import { useI18n } from "./i18n";
import { useNotices } from "./notices";

/**
 * The toast after a paste that came from a saved version (ADR-333).
 *
 * The envelope carries the version name, so a paste in another room can say where the
 * objects came from and offer the one Undo the paste is. A plain copy/paste says nothing:
 * the person already sees the objects under the cursor.
 */
export function useVersionPasteNotice(board: BoardDocument) {
  const { t, count } = useI18n();
  const { notify } = useNotices();
  return useCallback(
    ({ count: pasted, origin }: {
      count: number;
      origin?: { versionId: string; versionName: string; roomTitle: string };
    }) => {
      if (!origin) return;
      notify("success", {
        body: t("version.pasted", {
          objects: count("objects", pasted),
          name: origin.versionName,
        }),
        action: { label: t("version.undo"), onClick: () => board.undo.undo() },
      });
    },
    [board, count, notify, t],
  );
}
