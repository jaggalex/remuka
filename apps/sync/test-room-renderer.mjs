import { execFileSync } from "node:child_process";

// The render worker imports the generated module directly, outside Vitest.
// Each suite using it must also work alone on a clean checkout.
export function buildTestRoomRenderer() {
  execFileSync(process.execPath, ["apps/web/build-room-cover.mjs"], {
    cwd: new URL("../../", import.meta.url),
  });
}
