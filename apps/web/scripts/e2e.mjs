import { spawn, spawnSync } from "node:child_process";
import process from "node:process";

/**
 * E2E runner. The smoke suite exercises the deterministic local-first mode:
 * no Firebase web config may leak from `.env.local` into the production build
 * that Playwright serves. Set E2E_KEEP_FIREBASE_ENV=1 to test against a
 * configured backend instead (then the unconfigured-state specs skip).
 */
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
  const build = spawnSync(
    process.execPath,
    ["node_modules/next/dist/bin/next", "build"],
    { stdio: "inherit", env: process.env },
  );
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const test = spawn(process.execPath, ["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
});
test.on("exit", (code) => {
  process.exit(code ?? 1);
});
