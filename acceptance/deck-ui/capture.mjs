#!/usr/bin/env node
/**
 * Run the deck UI acceptance capture against the real stack (ADR-337).
 *
 * The ordinary gate must stay independent: this runner turns on `DECK_ACCEPTANCE`, starts
 * the same Playwright web servers every browser scenario uses, waits for the app URL, and
 * verifies that the manifest and its PNGs were produced. It writes only inside
 * `acceptance/deck-ui/`; no Figma call is made.
 *
 *   node acceptance/deck-ui/capture.mjs
 *   node acceptance/deck-ui/capture.mjs --billing   # the paid-plan PDF branch
 *   E2E_PORT_BASE=3570 node acceptance/deck-ui/capture.mjs
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectedCount, validateManifest } from "./mapping.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(dirname(here));
const appDir = join(here, "app");
const manifestPath = join(here, "manifest.json");

const base = Number(process.env.E2E_PORT_BASE ?? 3470);
const webPort = Number(process.env.E2E_WEB_PORT ?? 5175 + base);
const proxyPort = Number(process.env.E2E_PROXY_PORT ?? 1237 + base);
const billing = process.argv.includes("--billing");

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const args = ["e2e", "e2e/deck-acceptance.spec.ts", ...(billing ? ["--billing"] : [])];

await rm(appDir, { recursive: true, force: true });
await mkdir(appDir, { recursive: true });
await rm(manifestPath, { force: true });

console.log(`[deck-acceptance] stack base ${base}: app http://localhost:${webPort}, proxy http://localhost:${proxyPort}`);
console.log(`[deck-acceptance] ${billing ? "billing on: the paid PDF dialog branch" : "self-host default: the free PDF branch"}`);

const child = spawn(pnpm, args, {
  cwd: repo,
  stdio: "inherit",
  env: {
    ...process.env,
    DECK_ACCEPTANCE: "1",
    E2E_PORT_BASE: String(base),
  },
});

let ready = false;
const poll = setInterval(async () => {
  if (ready) return;
  try {
    const response = await fetch(`http://localhost:${webPort}/`);
    if (!response.ok) return;
    const proxy = await fetch(`http://localhost:${proxyPort}/health`);
    if (!proxy.ok) return;
    ready = true;
    console.log(`[deck-acceptance] verified app URL http://localhost:${webPort} and proxy health`);
  } catch {
    /* the web servers are still starting */
  }
}, 1_000);

const status = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("close", (code) => resolve(code ?? 1));
});
clearInterval(poll);

if (status !== 0) {
  console.error(`[deck-acceptance] playwright exited with ${status}`);
  process.exit(status);
}

if (!existsSync(manifestPath)) {
  console.error("[deck-acceptance] no manifest.json: the run produced no evidence");
  process.exit(1);
}

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (!Array.isArray(manifest)) {
  console.error("[deck-acceptance] manifest.json is not an array");
  process.exit(1);
}
const files = (await readdir(appDir)).filter((name) => name.endsWith(".png"));
console.log(
  `[deck-acceptance] ${manifest.length}/${expectedCount(billing)} expected manifest entries, ` +
    `${files.length} PNG files in acceptance/deck-ui/app/`,
);

const errors = validateManifest(manifest, { billing, pngFiles: files });

/** Read a PNG's pixel size; the manifest records CSS pixels, so dpr must multiply. */
function pngSize(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

for (const entry of manifest) {
  if (!entry.appSize || !entry.capture) continue;
  const width = Number.parseInt(entry.viewport, 10);
  const name = `${entry.state}@${width}@${entry.dpr}.png`;
  const [cssWidth, cssHeight] = entry.appSize.split("x").map(Number);
  const raster = pngSize(await readFile(join(appDir, name)));
  if (!raster) {
    errors.push(`${name}: not a PNG`);
    continue;
  }
  if (raster.width !== cssWidth * entry.dpr || raster.height !== cssHeight * entry.dpr) {
    errors.push(
      `${name}: raster ${raster.width}x${raster.height} != appSize ${entry.appSize} x dpr ${entry.dpr}`,
    );
  }
}

// The 390 panel is supposed to be a full-height sheet. A product that still lays it
// under the 52 px room header is reported, not patched: the element shot is honest and
// the size is in the manifest.
const panelSizes = new Set(
  manifest
    .filter((entry) => entry.capture === "panel" && entry.viewport.startsWith("390"))
    .map((entry) => entry.appSize),
);
for (const size of panelSizes) {
  if (size !== "390x844") {
    console.warn(
      `[deck-acceptance] 390 panel captured at ${size}, not the full 390x844 sheet ` +
        "(the room header is excluded by the element shot; no size was faked)",
    );
  }
}

if (errors.length) {
  for (const error of errors) console.error(`[deck-acceptance] ${error}`);
  process.exit(1);
}
console.log(
  `[deck-acceptance] mapping check: ${manifest.length} entries match figma-nodes.json; ` +
    "no duplicate or missing state/viewport; PNG sizes match appSize",
);

if (!ready) {
  console.error(`[deck-acceptance] the app URL was never observed at http://localhost:${webPort}`);
  process.exit(1);
}
