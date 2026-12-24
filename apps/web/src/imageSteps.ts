import {
  adoptServerWrite, changesNothing, dropServerWrite, hasArrived, hasEffect, passServerWrite, readServerWrite, type BoardDocument, type ServerWrite,
} from "@remo/doc";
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

/** How long ⌘Z answers for a picture the server has written and this tab has not seen. */
const ARRIVAL_MS = 15_000;

export function imageGesture(board: BoardDocument, onUndo?: () => void): ImageGesture {
  let cancelled = false;
  let closed = false;
  let landed: ReturnType<typeof adoptServerWrite>;
  /** One entry per file on its way; calling it says "not wanted any more". */
  const stops = new Set<() => void>();

  const outside = recordOnce(board, () => {
    cancelled = true;
    for (const stop of [...stops]) stop();
    onUndo?.();
    // Pictures that others have all changed since are not taken back, and the press must
    // not fall through to an older edit: it has already stopped the rest of the gesture.
    if (landed && canEditNow() && board.undo.undoStack.at(-1) === landed && hasEffect(board, landed)) board.undoOnce();
  });
  const settle = () => {
    if (closed && stops.size === 0) outside.drop();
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
          // The object follows the answer within a round trip. Without it — the write lost to
          // a simultaneous edit, or the tab is offline — ⌘Z must not stay taken for nothing.
          const late = setTimeout(release, ARRIVAL_MS);
          arrival.whenHere(file, (write) => {
            // No write to claim: somebody has already changed or removed the picture. A step
            // would take their edit back, or do nothing.
            if (write && canEditNow()) {
              if (changesNothing(write)) passServerWrite(board, write);
              else if (unwanted) dropServerWrite(board, write);
              else {
                const step = adoptServerWrite(board, write, landed);
                if (step) {
                  landed = step;
                  outside.advance();
                }
              }
            }
            clearTimeout(late);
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

/**
 * Notice the server's own write for this upload.
 *
 * It may come before or after the HTTP answer that names the object, so every picture that
 * arrives is kept from the start and the answer picks one. The wait also ends, with null,
 * when the room shows that the write is here but there is nothing to claim: the object came
 * already changed or removed, or its file is the one it had.
 */
function watchArrival(board: BoardDocument, { replaceWidgetId }: UploadOptions) {
  const seen: ServerWrite[] = [];
  const fileOf = (id: string) => board.widgets.get(id)?.fileId ?? null;
  const fileBefore = replaceWidgetId ? fileOf(replaceWidgetId) : null;
  let waiting: { file: UploadedFile; run: (write: ServerWrite | null) => void } | null = null;

  /** The write, null when there will be none, undefined while it is still on its way. */
  const outcome = (file: UploadedFile): ServerWrite | null | undefined => {
    const id = replaceWidgetId ?? file.objectId;
    if (!id) return null;
    const mine = seen.filter((entry) => entry.id === id && entry.value.fileId === file.id);
    if (file.id === fileBefore) {
      // The same file again. Only a write that changed nothing is surely the server's.
      return mine.find(changesNothing) ?? (mine.length > 0 ? null : undefined);
    }
    const write = mine.find((entry) => entry.before?.fileId !== file.id);
    if (write) return write;
    if (replaceWidgetId) return fileOf(id) !== fileBefore ? null : undefined;
    return hasArrived(board, id) ? null : undefined;
  };
  const observe: Parameters<typeof board.widgets.observe>[0] = (event) => {
    for (const id of event.keysChanged) {
      if (id === null || (replaceWidgetId && id !== replaceWidgetId)) continue;
      const write = readServerWrite(board, event, id);
      if (write?.value.type === "image" && Boolean(write.before) === Boolean(replaceWidgetId)) seen.push(write);
    }
    if (!waiting) return;
    const { file, run } = waiting;
    const write = outcome(file);
    if (write === undefined) return;
    waiting = null;
    // A write from inside an observer would join the server's transaction.
    queueMicrotask(() => run(write));
  };
  board.widgets.observe(observe);
  return {
    whenHere(file: UploadedFile, run: (write: ServerWrite | null) => void) {
      const write = outcome(file);
      if (write === undefined) waiting = { file, run };
      else run(write);
    },
    stop: () => board.widgets.unobserve(observe),
  };
}
