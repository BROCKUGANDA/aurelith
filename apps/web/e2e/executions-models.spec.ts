import { expect, test } from "@playwright/test";

/**
 * Executions and model surfaces with no backend configured. Each route must say
 * a workspace is required, and no page may present a metric the registry does
 * not declare (latency, throughput, benchmark, price).
 */
const ROUTES = [
  "/app/executions",
  "/app/executions/execution-demo",
  "/app/models",
  "/app/models/registry",
  "/app/models/compare",
] as const;

const FABRICATED_METRICS = [
  "tokens/sec",
  "tok/s",
  "tokens per second",
  "p50 latency",
  "p95 latency",
  "benchmark score",
  "MMLU",
  "price per 1M",
] as const;

for (const route of ROUTES) {
  test(`${route} states the workspace requirement and fabricates no metric`, async ({ page }) => {
    await page.goto(route);
    await expect(page.getByText(/requires a workspace/i).first()).toBeVisible();
    for (const metric of FABRICATED_METRICS) {
      await expect(page.getByText(metric, { exact: false })).toHaveCount(0);
    }
  });
}

test("the executions history route is a saved view of the list", async ({ page }) => {
  await page.goto("/app/executions/history");
  await expect(page).toHaveURL(/\/app\/executions\?range=7d$/);
  await expect(page.getByText(/requires a workspace/i).first()).toBeVisible();
});
