import { expect, test } from "@playwright/test";

/**
 * The 10 000-object paint baseline (review P6).
 *
 * The connector harness (60 notes, 120 lines) catches a painter regression; this one
 * catches the size the product says it supports. It asserts the documented floor, not a
 * laptop's absolute speed: 30 fps average and no 150 ms frame. The reference machine's
 * tighter target (16 ms average, 80 ms worst) is printed on every run so a regression is
 * visible before the CI floor is reached.
 *
 * The scene is loaded three times and the best average counts. A shared runner schedules
 * other work between frames, and that noise only adds to the measured time: the same
 * commit produced 14.1 ms and 19.8 ms. The CI floor is 33.4 ms because the runner measured
 * 16.6–19.8 ms for this scene; a real painter regression raises all three loads.
 */
const RUNS = 3;
/** 30 fps and no 150 ms frame — the floor the product promises on a shared machine. */
const CI_FLOOR = { average: 33.4, worst: 150 } as const;
/** The reference-machine target, printed for context and not asserted in CI. */
const REFERENCE = { average: 16, worst: 80 } as const;

test("10 000 objects stay inside the paint budget", async ({ page }) => {
  const runs: Array<{
    average: number;
    worst: number;
    objects: number;
    visible: number;
    rotated: number;
  }> = [];

  for (let run = 0; run < RUNS; run += 1) {
    await page.goto("/__ds?view=scale&lang=en");
    await page.waitForFunction(
      () => Boolean((window as unknown as Record<string, unknown>).__scalePerf),
      undefined,
      { timeout: 90_000 },
    );
    const measured = (await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__scalePerf,
    )) as { average: number; worst: number; objects: number; visible: number; rotated: number };

    // Every load must be the same scene, or its average cannot win the comparison.
    expect(measured.objects).toBe(10_000);
    expect(measured.visible).toBeGreaterThan(400);
    expect(measured.rotated).toBeGreaterThanOrEqual(500);
    runs.push(measured);
    console.log(`scale perf run ${run + 1}`, measured);
  }

  const best = runs.reduce((a, b) => (b.average < a.average ? b : a));
  console.log("scale perf best", best, `of ${RUNS}`);
  console.log("scale perf budget", { ci: CI_FLOOR, reference: REFERENCE });
  expect(best.average).toBeLessThan(CI_FLOOR.average);
  expect(best.worst).toBeLessThan(CI_FLOOR.worst);
});
