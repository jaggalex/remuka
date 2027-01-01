import { useEffect, useRef, useState, type RefObject } from "react";
import type { Widget } from "@remo/model";
import { originalFileUrl } from "./apiFiles";
import { attachmentFilename } from "./backupFormat";
import { currentRoom } from "./identity";

/**
 * The name a picture was uploaded with. `null` is the server's answer that there is none for
 * this person; `undefined` means it did not answer, so the question may be asked again.
 */
export async function originalFileName(url: string, signal: AbortSignal): Promise<string | null | undefined> {
  try {
    const response = await fetch(url, { method: "HEAD", cache: "no-store", signal });
    if (response.ok) return attachmentFilename(response.headers.get("Content-Disposition") ?? "");
    return response.status >= 500 || response.status === 429 ? undefined : null;
  } catch {
    // Offline, revoked or closed: the object keeps its ordinary title.
    return undefined;
  }
}

const AT_ONCE = 4;
const RETRY_AFTER = 60_000;
const NONE: ReadonlyMap<string, string> = new Map();

/**
 * Answers of one room for the life of the tab (ADR-375): every question is an access check
 * and a storage read on the server. In memory only, and dropped with the room or the right.
 */
let known = { room: "", names: new Map<string, string>(), quietUntil: new Map<string, number>() };

export function forgetNames(room: string): void {
  known = { room, names: new Map(), quietUntil: new Map() };
}

/** The remembered names, for this room and only while the person may take its files. */
export function rememberedNames(room: string, allowed: boolean): ReadonlyMap<string, string> {
  return allowed && known.room === room ? known.names : NONE;
}

/** Which pictures have no words of their own and no answer yet. */
export function namesToAsk(widgets: readonly Widget[], room: string, now = Date.now()): string[] {
  const memory = known.room === room ? known : null;
  return [...new Set(widgets.flatMap(({ type, fileId, name, title, content, alt }) =>
    type === "image" && fileId && !name && !title && !content && !alt ? [fileId] : []))]
    .filter((id) => !memory?.names.has(id) && (memory?.quietUntil.get(id) ?? 0) <= now);
}

export class NameLoader {
  private readonly controller = new AbortController();
  private readonly asked = new Set<string>();
  private readonly queue: string[] = [];
  private running = 0;

  constructor(private readonly room: string, private readonly onName: () => void) {
    if (known.room !== room) forgetNames(room);
  }

  /** Adds what is new; a question already asked by this loader is not repeated. */
  add(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.asked.has(id)) continue;
      this.asked.add(id);
      this.queue.push(id);
    }
    while (this.running < AT_ONCE && this.queue.length) void this.ask(this.queue.shift()!);
  }

  stop(): void {
    this.queue.length = 0;
    this.controller.abort();
  }

  private async ask(id: string): Promise<void> {
    const memory = known;
    this.running += 1;
    const name = await originalFileName(originalFileUrl(id, this.room), this.controller.signal);
    this.running -= 1;
    // Closed meanwhile, or the right is gone: this answer is for nobody.
    if (this.controller.signal.aborted || memory !== known) return;
    if (name) {
      known.names.set(id, name);
      this.onName();
    } else {
      known.quietUntil.set(id, name === null ? Infinity : Date.now() + RETRY_AFTER);
    }
    this.add([]);
  }
}

/** Is the element laid out: neither in a closed panel nor in a folded group? */
export function useLaidOut(target: RefObject<Element>): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    // A fold keeps its content mounted, and some browsers keep its boxes too; a hidden panel has none.
    const measure = () =>
      setShown(!element.closest("details:not([open])") && element.getClientRects().length > 0);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    document.addEventListener("toggle", measure, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("toggle", measure, true);
    };
  }, [target]);
  return shown;
}

/** File names of the pictures in a list. Asked only while the list is `shown`. */
export function useOriginalNames(
  widgets: readonly Widget[],
  allowed: boolean,
  shown: boolean,
): ReadonlyMap<string, string> {
  const room = currentRoom();
  const active = allowed && shown;
  const loader = useRef<NameLoader | null>(null);
  const [, refresh] = useState(0);
  const wanted = active ? namesToAsk(widgets, room).join(" ") : "";

  useEffect(() => {
    if (!allowed) forgetNames("");
  }, [allowed]);
  useEffect(() => {
    if (!active) return;
    const current = new NameLoader(room, () => refresh((n) => n + 1));
    loader.current = current;
    return () => {
      loader.current = null;
      current.stop();
    };
  }, [active, room]);
  useEffect(() => {
    if (wanted) loader.current?.add(wanted.split(" "));
  }, [active, room, wanted]);

  return rememberedNames(room, allowed);
}
