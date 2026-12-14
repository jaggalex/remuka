import { fileURLToPath } from "node:url";
import { parentPort } from "node:worker_threads";
import { createCanvas, loadImage, Path2D, GlobalFonts } from "@napi-rs/canvas";
import { coverScene } from "./dist/room-cover.mjs";

globalThis.Path2D ??= Path2D;

let scene;
let view;

parentPort.on("message", async (job) => {
  try {
    if (job.state) {
      view = job.view;
      if (view) GlobalFonts.loadFontsFromDir(fileURLToPath(new URL("../../packages/ui/src/fonts/", import.meta.url)));
      scene = coverScene(job.state, view);
      if (!scene) {
        parentPort.postMessage({ error: "frame not found", code: "FRAME_NOT_FOUND" });
        return;
      }
      parentPort.postMessage({ fileIds: scene.fileIds });
      return;
    }
    const images = new Map();
    for (const [id, bytes] of job.files) {
      try { images.set(id, await loadImage(Buffer.from(bytes))); } catch { /* painter shows unavailable */ }
    }
    const canvas = createCanvas(scene.width, scene.height);
    scene.paint(canvas.getContext("2d"), images);
    if (view) {
      const { width, height, scale, box } = scene;
      parentPort.postMessage({ data: await canvas.encode("png"), width, height, scale, box });
      return;
    }
    for (const quality of [82, 65, 45, 25]) {
      const data = await canvas.encode("webp", quality);
      if (data.length <= 150 * 1024) {
        parentPort.postMessage({ data });
        return;
      }
    }
    throw new Error("cover exceeds byte limit");
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
});
