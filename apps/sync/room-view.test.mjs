import { execFileSync } from "node:child_process";
import { beforeAll, expect, it } from "vitest";
import sharp from "sharp";
import { renderRoomView } from "./room-covers.mjs";
import { Y } from "./y.mjs";

beforeAll(() => execFileSync(process.execPath, ["apps/web/build-room-cover.mjs"], {
  cwd: new URL("../../", import.meta.url),
}));

it("renders current text, overhanging children, and the complete room through the export painter", async () => {
  const doc = new Y.Doc();
  const widgets = doc.getMap("widgets");
  const frame = { id: "frame", type: "frame", x: 0, y: 0, width: 400, height: 300, title: "Product" };
  const note = { id: "note", type: "sticky_note", parentId: "frame", x: 170, y: 15, width: 140, height: 100 };
  widgets.set(frame.id, frame);
  widgets.set(note.id, note);
  widgets.set("elsewhere", { ...frame, id: "elsewhere", x: 5000 });
  const text = new Y.Text("Проверить карту");
  doc.getMap("texts").set(note.id, text);
  const render = (frameId) => renderRoomView({ state: Y.encodeStateAsUpdate(doc), frameId });
  try {
    const overview = await render();
    const before = await render(frame.id);
    expect(overview.width).toBeLessThanOrEqual(1440);
    expect(before.box.width).toBeLessThan(overview.box.width);
    expect(before.box.x + before.box.width).toBeGreaterThan(note.x + note.width / 2);
    const bytes = Buffer.from(before.data, "base64");
    expect(await sharp(bytes).metadata()).toMatchObject({ format: "png", width: before.width, height: before.height });
    text.insert(0, "Исправлено: ");
    const after = await render(frame.id);
    expect(after.data).not.toBe(before.data);
    expect(after.revision).not.toBe(before.revision);
    await expect(render(note.id)).rejects.toMatchObject({ code: "FRAME_NOT_FOUND" });
  } finally { doc.destroy(); }
});
