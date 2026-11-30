import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";

/**
 * E2E runner. The smoke suite exercises the deterministic local-first mode:
 * no Firebase web config may leak from `.env.local` into the production build
 * that Playwright serves. Set E2E_KEEP_FIREBASE_ENV=1 to test against a
 * configured backend instead (then the unconfigured-state specs skip).
 *
 * Binaries are resolved through Node's module graph rather than hard-coded
 * relative paths: pnpm's hoisted node-linker places packages at the workspace
 * root on Linux runners, where `apps/web/node_modules/next` does not exist.
 */
const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
// The package's `exports` map does not expose cli.js directly; resolve its
// package.json and take the sibling CLI file, which is stable across versions.
const playwrightCli = join(dirname(require.resolve("@playwright/test/package.json")), "cli.js");

const FIREBASE_ENV_KEYS = [
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
  "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
  "NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID",
];

if (process.env.E2E_KEEP_FIREBASE_ENV !== "1") {
  // Empty strings, not deletes: `next build` reads `.env.local` itself, and an
  // explicitly-set process-env value takes precedence over any env file.
  for (const key of FIREBASE_ENV_KEYS) {
    process.env[key] = "";
  }
}

if (process.env.PLAYWRIGHT_SKIP_WEBSERVER !== "1") {
  const build = spawnSync(process.execPath, [nextBin, "build"], {
    stdio: "inherit",
    env: process.env,
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const test = spawn(process.execPath, [playwrightCli, "test", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
});
test.on("exit", (code) => {
  process.exit(code ?? 1);
});
