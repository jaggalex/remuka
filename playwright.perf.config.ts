import base from "./playwright.config";

/**
 * The paint budgets that need a quiet host, apart from the PR gate: the 10 000-object
 * scene and the 1000-note section whose answers turn (ADR-320 §4, stage Р3).
 *
 * The ordinary `pnpm e2e` / `pnpm verify --e2e` ignores `perf-scale.spec.ts`: a shared
 * GitHub runner measured 17.3 ms against the 16 ms budget, while the same test passes on
 * a quiet host. The servers, database, ports and reporters are the base config; only the
 * file selection changes. Run it with `pnpm e2e:perf-scale`, the `perf` PR label or the
 * nightly `perf` workflow.
 */
export default {
  ...base,
  testMatch: ["**/perf-scale.spec.ts", "**/perf-flip.spec.ts"],
  testIgnore: [],
};
