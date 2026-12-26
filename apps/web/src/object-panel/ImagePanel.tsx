import type { BarPlacement } from "./barSpot";
import { useSelectedCommand } from "../selection-ui/commandExecution";
import { useLayoutEffect, useRef, useState } from "react";
import type { BoardDocument } from "@remo/doc";
import { setImageAlt } from "@remo/doc";
import { Button, IconButton } from "@remo/ui";
import { useI18n } from "../i18n";
import { IMAGE_ACCEPT, ImageUploadError } from "../apiFiles";
import { imageGesture } from "../imageSteps";
import { currentRoom } from "../identity";
import { openImageViewer } from "../imageViewer";
import { BarControl, ObjectBar } from "./ObjectBar";
import { usePopover } from "../usePopover";
import { ImageAltWindow } from "./ImageAltWindow";

/**
 * The object bar of a selected picture (`spec/images.md` §9.5).
 *
 * Replace · Description · Open · More. A picture has no colour, size preset or text mark,
 * so the note bar would be empty furniture; what a picture does have is a file behind it,
 * a description in front of it and a viewer over it. Everything here is one document edit
 * or one upload — there is no third kind of action.
 */

export interface ImageBarTarget {
  id: string;
  /** Screen box and placement, for the shared bar frame. */
  rect: { left: number; top: number; width: number; height: number };
  placement: BarPlacement;
  /** Centre in board units: the upload keeps the object where it is. */
  x: number;
  y: number;
  width: number;
  alt?: string;
  fileId?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  /** A locked picture has no Replace, and Description and the size change are refused. */
  locked: boolean;
}

type PopoverName = "alt" | null;

export function ImagePanel({
  target,
  board,
  onNotice,
  onMore,
}: {
  target: ImageBarTarget | null;
  board: BoardDocument;
  onNotice: (text: string) => void;
  /** `⋯`: the picture's menu beside the button (ADR-321). */
  onMore: (anchor: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const run = useSelectedCommand(board, target ? [target.id] : []);
  const { open, setOpen, ref } = usePopover<PopoverName>(target?.id);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const descriptionAnchor = useRef<HTMLSpanElement>(null);
  const previousOpen = useRef<PopoverName>(null);
  useLayoutEffect(() => {
    if (previousOpen.current === "alt" && !open && document.activeElement === document.body) {
      descriptionAnchor.current?.querySelector("button")?.focus();
    }
    previousOpen.current = open;
  }, [open]);

  if (!target) return null;

  /**
   * Replace is one upload (§5.3): the server stores the bytes and dispatches
   * `board.image.replace` for this object, so there is no second object to adopt and
   * nothing to delete afterwards. The document delivers the new file, and the gesture makes
   * it one step of ⌘Z (ADR-361).
   */
  const replace = async (file: File) => {
    setBusy(true);
    const gesture = imageGesture(board);
    try {
      await gesture.upload({
        boardId: currentRoom(),
        file,
        at: { x: target.x, y: target.y },
        replaceWidgetId: target.id,
      });
    } catch (failure) {
      const reason = failure instanceof ImageUploadError ? failure.reason : "unknown";
      // ⌘Z stopped it: the person knows, and nothing went wrong.
      if (reason === "cancelled") return;
      onNotice(
        reason === "too_large"
          ? t("image.error.tooLarge")
          : reason === "bad_type"
            ? t("image.error.badType")
            : reason === "quota" || reason === "room_images"
              ? t("image.error.quota")
              : t("image.error.unknown"),
      );
    } finally {
      gesture.close();
      setBusy(false);
    }
  };

  return (
    <ObjectBar bar="image" ref={ref} className="image-selection-bar" placement={target.placement} label={t("tool.image")}>
      <input
        ref={input}
        type="file"
        className="image-intake-input"
        accept={IMAGE_ACCEPT}
        // The bar's Replace button is the control; this input is opened by it.
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void run("image.replace", () => replace(file));
        }}
      />

      <strong className="image-bar-title">{t("tool.image")}</strong>

      <BarControl id="image.description">
        <span className="sb-anchor" ref={descriptionAnchor}>
          <Button
            size="compact"
            variant="ghost"
            disabled={target.locked}
            selected={open === "alt"}
            aria-expanded={open === "alt"}
            onClick={() => setOpen(open === "alt" ? null : "alt")}
          >
            {t("image.description")}
          </Button>
          {open === "alt" && (
            <ImageAltWindow
              alt={target.alt ?? ""}
              onSave={(value) => run("image.description", () => setImageAlt(board, target.id, value))}
              onClose={() => setOpen(null)}
            />
          )}
        </span>
      </BarControl>

      <BarControl id="image.replace">
        {/* A locked picture has no Replace at all: the lock is the answer, not a greyed
            button that would explain itself on hover (§9.5). */}
        {!target.locked && (
          <Button size="compact" variant="ghost" loading={busy} onClick={() => input.current?.click()}>
            {t("image.replace")}
          </Button>
        )}
      </BarControl>

      <BarControl id="image.open">
        <Button size="compact" variant="ghost" onClick={() => run("image.open", () => openImageViewer(target.id))}>
          {t("image.open")}
        </Button>
      </BarControl>

      <BarControl id="more">
        <IconButton
          icon="more"
          size="compact"
          label={t("sticky.more")}
          aria-haspopup="menu"
          // The picture's menu (ADR-321): natural size and the original are rows of it now.
          data-object-menu=""
          onClick={(event) => onMore(event.currentTarget)}
        />
      </BarControl>
    </ObjectBar>
  );
}
