/**
 * Per-state, per-viewport Figma mapping for the deck UI acceptance capture (ADR-337).
 *
 * `manifest.json` used to carry one concatenated `FIGMA_NODE` table, so every 1024 and
 * 390 shot inherited the 1440 node. This module reads `figma-nodes.json` instead and
 * refuses to fall back: a state or width without an explicit key is an error, and `null`
 * is a deliberate "no unambiguous frame".
 *
 * `capture.mjs` also uses this module after a run to prove that the manifest is complete,
 * duplicate-free, still 130 entries (124 with --billing) and consistent with the PNGs.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const MAPPING_PATH = join(here, "figma-nodes.json");

/** @typedef {{ state: string, viewport: string, dpr: number, figmaNodeId: string | null, capture?: string, appSize?: string }} ManifestEntry */

const file = JSON.parse(readFileSync(MAPPING_PATH, "utf8"));
export const FILE_KEY = file.fileKey;
export const WIDTHS = file.widths;
export const NODES = file.nodes;

/** The logical viewport for each captured width (the heights match `VIEWPORTS` in the spec). */
export const VIEWPORT = { 1440: "1440x900", 1024: "1024x768", 390: "390x844" };

/**
 * States a default run produces, in the order the capture visits them. `pdf-ready` and
 * `pdf-progress` are replaced by `pdf-no-plan` in the billing run.
 */
export const DEFAULT_STATES = [
  "panel-empty",
  "panel-list",
  "sorter-selected",
  "sorter-drag",
  "panel-theme",
  "panel-check",
  "gallery",
  "inspector",
  "pdf-ready",
  "pdf-progress",
  "pdf-no-slides",
  "stage-presenter",
  "stage-audience",
  "stage-last",
  "panel-list-graphite",
  "stage-presenter-graphite",
  "panel-list-4x3",
  "stage-presenter-4x3",
  "panel-list-en",
  "stage-presenter-en",
  "sorter-off-format",
  "notes",
];

export const BILLING_REPLACEMENT = ["pdf-no-plan"];
export const BILLING_REPLACED = ["pdf-ready", "pdf-progress"];

/**
 * States drawn inside `.deck-panel`. At 390 they are element shots (the full-height
 * sheet, no room header); at 1440/1024 they stay full-viewport shots for the crop
 * protocol.
 */
export const PANEL_STATES = [
  "panel-empty",
  "panel-list",
  "sorter-selected",
  "sorter-drag",
  "panel-theme",
  "panel-check",
  "panel-list-graphite",
  "panel-list-4x3",
  "panel-list-en",
  "sorter-off-format",
];

export function statesFor(billing = false) {
  return billing
    ? [...DEFAULT_STATES.filter((state) => !BILLING_REPLACED.includes(state)), ...BILLING_REPLACEMENT]
    : [...DEFAULT_STATES];
}

/** The notes popup is a desktop surface; it is not captured at 390. */
export function widthsFor(state) {
  return state === "notes" ? WIDTHS.filter((width) => width !== 390) : [...WIDTHS];
}

export function expectedCount(billing = false) {
  let count = 0;
  for (const state of statesFor(billing)) count += widthsFor(state).length * 2;
  return count;
}

/** @returns {string | null | undefined} undefined means the mapping is missing a key. */
export function figmaNodeFor(state, width) {
  const byWidth = NODES[state];
  if (!byWidth) return undefined;
  const key = String(width);
  if (!Object.prototype.hasOwnProperty.call(byWidth, key)) return undefined;
  return byWidth[key];
}

const NODE_ID = /^\d+:\d+$/;

/** Validate the mapping file itself; no canvas, no network. */
export function validateMapping() {
  const errors = [];
  if (!Array.isArray(WIDTHS) || WIDTHS.length === 0) errors.push("widths must be a non-empty array");
  if (!file.fileKey) errors.push("fileKey is missing");
  if (!NODES || typeof NODES !== "object") return [...errors, "nodes must be an object"];

  const owners = new Map();
  for (const state of statesFor(false)) {
    if (!(state in NODES)) errors.push(`missing state in figma-nodes.json: ${state}`);
  }
  for (const state of statesFor(true)) {
    if (!(state in NODES)) errors.push(`missing state in figma-nodes.json: ${state}`);
  }

  for (const [state, byWidth] of Object.entries(NODES)) {
    if (!byWidth || typeof byWidth !== "object" || Array.isArray(byWidth)) {
      errors.push(`${state}: expected an object keyed by width`);
      continue;
    }
    const actual = Object.keys(byWidth);
    for (const width of WIDTHS) {
      if (!Object.prototype.hasOwnProperty.call(byWidth, String(width))) {
        errors.push(`${state}: missing width ${width} (use null when there is no frame)`);
      }
    }
    for (const width of actual) {
      if (!WIDTHS.includes(Number(width))) errors.push(`${state}: unexpected width ${width}`);
    }
    for (const [width, nodeId] of Object.entries(byWidth)) {
      if (nodeId === null) continue;
      if (typeof nodeId !== "string" || !NODE_ID.test(nodeId)) {
        errors.push(`${state}@${width}: "${nodeId}" is not a Figma node id or null`);
        continue;
      }
      const owner = `${state}@${width}`;
      if (owners.has(nodeId) && owners.get(nodeId) !== owner) {
        errors.push(`node ${nodeId} is mapped twice: ${owners.get(nodeId)} and ${owner}`);
      }
      owners.set(nodeId, owner);
    }
  }
  return errors;
}

/**
 * Validate a manifest after a run.
 * @param {ManifestEntry[]} manifest
 * @param {{ billing?: boolean, pngFiles?: string[] }} options
 */
export function validateManifest(manifest, { billing = false, pngFiles = [] } = {}) {
  const errors = [...validateMapping()];
  const states = statesFor(billing);

  const entries = new Map();
  for (const entry of manifest) {
    const key = `${entry.state}@${entry.viewport}@${entry.dpr}`;
    if (entries.has(key)) errors.push(`duplicate manifest entry: ${key}`);
    entries.set(key, entry);
  }

  // A missing state must not hide behind a matching total.
  for (const state of states) {
    for (const width of widthsFor(state)) {
      for (const dpr of [1, 2]) {
        const key = `${state}@${VIEWPORT[width]}@${dpr}`;
        if (!entries.has(key)) errors.push(`missing manifest entry: ${key}`);
      }
    }
  }
  for (const key of entries.keys()) {
    const [state] = key.split("@");
    if (!states.includes(state)) errors.push(`unexpected manifest entry: ${key}`);
  }

  const owners = new Map();
  for (const entry of manifest) {
    const width = Number.parseInt(entry.viewport, 10);
    if (!Number.isFinite(width) || !WIDTHS.includes(width)) {
      errors.push(`${entry.state}: unreadable viewport "${entry.viewport}"`);
      continue;
    }
    if (!widthsFor(entry.state).includes(width)) {
      errors.push(`${entry.state}: ${width} is not captured for this state`);
    }
    const expected = figmaNodeFor(entry.state, width);
    if (expected === undefined) {
      errors.push(`${entry.state}@${width}: no mapping in figma-nodes.json`);
    } else if (expected !== entry.figmaNodeId) {
      errors.push(
        `${entry.state}@${width}: manifest figmaNodeId ${entry.figmaNodeId} != mapped ${expected}`,
      );
    }
    if (entry.figmaNodeId) {
      const owner = `${entry.state}@${entry.viewport}`;
      const existing = owners.get(entry.figmaNodeId);
      if (existing && existing !== owner) {
        errors.push(`figmaNodeId ${entry.figmaNodeId} is reused by ${existing} and ${owner}`);
      }
      owners.set(entry.figmaNodeId, owner);
    }
    if (entry.capture !== undefined && entry.capture !== "page" && entry.capture !== "panel") {
      errors.push(`${entry.state}@${entry.viewport}: capture must be "page" or "panel"`);
    }
    if (PANEL_STATES.includes(entry.state)) {
      if (width === 390 && entry.capture !== "panel") {
        errors.push(`${entry.state}@390: a panel state must be captured from .deck-panel`);
      }
      if (width !== 390 && entry.capture === "panel") {
        errors.push(`${entry.state}@${width}: full-viewport capture expected, not a panel crop`);
      }
    }
    if (entry.appSize !== undefined && !/^\d+x\d+$/.test(entry.appSize)) {
      errors.push(`${entry.state}@${entry.viewport}: appSize "${entry.appSize}" is not WxH`);
    }
  }

  if (manifest.length !== expectedCount(billing)) {
    errors.push(
      `manifest has ${manifest.length} entries; a ${billing ? "billing" : "default"} run must have ${expectedCount(billing)}`,
    );
  }

  const manifestFiles = new Set(
    manifest.map((entry) => {
      const width = Number.parseInt(entry.viewport, 10);
      return `${entry.state}@${width}@${entry.dpr}.png`;
    }),
  );
  for (const file of pngFiles) {
    if (!manifestFiles.has(file)) errors.push(`PNG without a manifest entry: ${file}`);
  }
  for (const file of manifestFiles) {
    if (!pngFiles.includes(file)) errors.push(`manifest entry without a PNG: ${file}`);
  }

  return errors;
}

// `node acceptance/deck-ui/mapping.mjs` is the mapping-only check: no Playwright, no DB.
const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const errors = validateMapping();
  if (errors.length) {
    for (const error of errors) console.error(`[deck-acceptance] mapping: ${error}`);
    process.exit(1);
  }
  console.log(
    `[deck-acceptance] figma-nodes.json: ${Object.keys(NODES).length} states x ${WIDTHS.length} widths, ` +
      `no duplicate or missing node; expected ${expectedCount(false)} default / ${expectedCount(true)} billing entries`,
  );
}
