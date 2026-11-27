import { defineConfig, devices } from "@playwright/test";

const PORT = 3211;
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const externalServer = process.env.PLAYWRIGHT_SKIP_WEBSERVER === "1";
 const useDevServer = process.env.PLAYWRIGHT_USE_DEV === "1";
const nextCli = `"${process.execPath}" node_modules/next/dist/bin/next`;

/**
 * Smoke suite. Runs against the real dev server — no mocked network, no injected
 * DOM state. Theme assertions read the live `data-theme` attribute.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: process.env.CI
    ? [["github"], ["list"], ["json", { outputFile: "test-results/results.json" }]]
    : [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium-desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  ...(externalServer
    ? {}
    : {
        webServer: {
          command: `${nextCli} ${useDevServer ? "dev --webpack" : "start"} --port ${PORT}`,
          url: baseURL,
          reuseExistingServer: !process.env.CI && useDevServer,
          timeout: 300_000,
          stdout: "pipe",
          stderr: "pipe",
        },
      }),
});
