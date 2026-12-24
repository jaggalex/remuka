import { adoptServerWrite, dropServerWrite, type BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { canEditNow } from "./accessSnapshot";
import { ImageUploadError, uploadImage, type UploadedFile, type UploadOptions } from "./apiFiles";
import { recordOnce } from "./outsideHistory";

/**
 * Uploads as steps of ⌘Z (ADR-361).
 *
 * The server creates and replaces pictures (ADR-249), so the document's history does not
 * see them. One gesture — a drop, a paste, a choice in the picker, a replacement — is one
 * step, however many files it carries:
 *
 * - while files are on their way, ⌘Z stops them and takes back what has already landed;
 * - once a picture is in the room it is an ordinary step of the document's own history.
 */
export interface ImageGesture {
  upload(options: UploadOptions): Promise<UploadedFile>;
  /** No more files will follow; the gesture ends when the last one has settled. */
  close(): void;
}

export function imageGesture(board: BoardDocument, onUndo?: () => void): ImageGesture {
  let cancelled = false;
  let closed = false;
  let landed: ReturnType<typeof adoptServerWrite>;
  /** One entry per file on its way; calling it says "not wanted any more". */
  const stops = new Set<() => void>();

  const step = recordOnce(board, () => {
    cancelled = true;
    for (const stop of [...stops]) stop();
    onUndo?.();
    if (landed && canEditNow() && board.undo.undoStack.at(-1) === landed) board.undoOnce();
  });
  const settle = () => {
    if (closed && stops.size === 0) step.drop();
  };

  return {
    upload(options) {
      if (cancelled || options.signal?.aborted) {
        return Promise.reject(new ImageUploadError("cancelled"));
      }
      return new Promise((resolve, reject) => {
        const request = new AbortController();
        const arrival = watchArrival(board, options);
        let unwanted = false;
        const stop = () => {
          unwanted = true;
          release();
          reject(new ImageUploadError("cancelled"));
        };
        const release = () => {
          options.signal?.removeEventListener("abort", stop);
          stops.delete(stop);
          settle();
        };
        stops.add(stop);
        options.signal?.addEventListener("abort", stop, { once: true });
        uploadImage({
          ...options,
          signal: request.signal,
          onProgress: (fraction) => {
            if (!unwanted) options.onProgress?.(fraction);
            // Aborting is safe only while bytes are still leaving. A body that is out will
            // be turned into an object whatever the browser does, so that request is left
            // to end and its picture is taken away when it arrives.
            else if (fraction < 1) request.abort();
          },
        }).then((file) => {
          options.signal?.removeEventListener("abort", stop);
          arrival.whenHere(file.id, ({ id, before, written }) => {
            // Somebody has already changed the picture: it is theirs as well now, and a
            // step that removes it would take their edit with it.
            if (board.widgets.get(id) === written && canEditNow()) {
              if (unwanted) dropServerWrite(board, id, before);
              else {
                landed = adoptServerWrite(board, id, before, landed);
                step.advance();
              }
            }
            arrival.stop();
            release();
          });
          resolve(file);
        }, (failure) => {
          arrival.stop();
          release();
          reject(failure);
        });
      });
    },
    close() {
      closed = true;
      settle();
    },
  };
}

interface Arrival {
  id: string;
  /** What stood under this id before the server wrote, or null for a new picture. */
  before: Widget | null;
  written: Widget;
}

/**
 * Notice the server's own write for this upload, by the place and the file it carries.
 *
 * It may come before or after the HTTP answer that names the file, so everything that fits
 * the place is kept from the start and the answer picks one.
 */
function watchArrival(board: BoardDocument, { at, replaceWidgetId }: UploadOptions) {
  const seen = new Map<string, Arrival>();
  let waiting: { fileId: string; run: (arrival: Arrival) => void } | null = null;
  type MapEvent = { changes: { keys: Map<string, { action: string; oldValue: unknown }> } };
  const observe = (event: MapEvent) => {
    event.changes.keys.forEach((change, id) => {
      const written = board.widgets.get(id);
      if (written?.type !== "image" || !written.fileId) return;
      if (replaceWidgetId) {
        const before = change.oldValue as Widget | undefined;
        if (id !== replaceWidgetId || !before || before.fileId === written.fileId) return;
        seen.set(written.fileId, { id, before, written });
      } else if (change.action === "add" && written.x === at.x && written.y === at.y) {
        seen.set(written.fileId, { id, before: null, written });
      }
    });
    const arrival = waiting && seen.get(waiting.fileId);
    if (!waiting || !arrival) return;
    const { run } = waiting;
    waiting = null;
    // A write from inside an observer would join the server's transaction.
    queueMicrotask(() => run(arrival));
  };
  board.widgets.observe(observe as never);
  return {
    whenHere(fileId: string, run: (arrival: Arrival) => void) {
      const arrival = seen.get(fileId);
      if (arrival) run(arrival);
      else waiting = { fileId, run };
    },
    stop: () => board.widgets.unobserve(observe as never),
  };
}
