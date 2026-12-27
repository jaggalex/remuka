import { useEffect, useState } from "react";
import type { Widget } from "@remo/model";
import { originalFileUrl } from "./apiFiles";
import { attachmentFilename } from "./backupFormat";
import { currentRoom } from "./identity";

/** The name a picture was uploaded with; null when this person may not download it. */
export async function originalFileName(url: string, signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(url, { method: "HEAD", cache: "no-store", signal });
    return response.ok ? attachmentFilename(response.headers.get("Content-Disposition") ?? "") : null;
  } catch {
    // Offline, revoked or closed: the object keeps its ordinary title.
    return null;
  }
}

const AT_ONCE = 4;

/** File names of the pictures that have no words of their own, asked once per open list. */
export function useOriginalNames(widgets: readonly Widget[], enabled: boolean): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const wanted = enabled
    ? [...new Set(widgets.flatMap((widget) =>
        widget.type === "image" && widget.fileId && !widget.name && !widget.title && !widget.content && !widget.alt
          ? [widget.fileId] : []))].sort().join(" ")
    : "";
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    const queue = wanted.split(" ");
    const work = async () => {
      for (let id = queue.shift(); id && !controller.signal.aborted; id = queue.shift()) {
        const fileId = id;
        const name = await originalFileName(originalFileUrl(fileId, currentRoom()), controller.signal);
        if (name && !controller.signal.aborted) setNames((current) => new Map(current).set(fileId, name));
      }
    };
    for (let i = 0; i < AT_ONCE; i += 1) void work();
    return () => controller.abort();
  }, [wanted]);
  return names;
}
