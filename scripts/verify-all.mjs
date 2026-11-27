#!/usr/bin/env node
/**
 * AURELITH local verification runner.
 *
 * Runs the guards, then the web and functions gates, sequentially, and prints a
 * summary table with wall-clock times.
 *
 *   node scripts/verify-all.mjs              # stop at the first failure
 *   node scripts/verify-all.mjs --continue   # run everything, report all results
 *   node scripts/verify-all.mjs --fast       # guards only (no build, no tests)
 *   node scripts/verify-all.mjs --record     # write artifacts/verify/<UTC>/ logs + summary.json
 *   node scripts/verify-all.mjs --record=dir  # write them under an explicit directory
 *
 * Deliberately NOT included: emulators (`npm run test:rules`) and Playwright
 * (`test:e2e`). Both bind ports and need a JVM/browser; running them inside a
 * "verify everything" loop makes the loop flaky and hides the real signal. They
 * have their own jobs in `.github/workflows/ci.yml`.
 *
 * Exit codes: 0 all selected steps passed, 1 at least one failed, 3 usage error.
 */

 import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const args = new Set(process.argv.slice(2));
const keepGoing = args.has("--continue");
const fast = args.has("--fast");

/** --record | --record=dir | --record dir */
let recordDir = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--record") recordDir = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : defaultRecordDir();
  else if (argv[i].startsWith("--record=")) recordDir = argv[i].slice("--record=".length);
}
function defaultRecordDir() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "Z");
  return join("artifacts", "verify", stamp);
}
function slug(name) {
  return name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
}

/** `shell: true` is required on Windows where pnpm/npm are `.cmd` shims. */
function run(command, cwd, timeoutMs) {
  const started = Date.now();
  const res = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, CI: "true", NEXT_TELEMETRY_DISABLED: "1" },
  });
  const elapsed = Date.now() - started;
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  const ok = res.status === 0 && !res.error;
  return { ok, elapsed, status: res.status, signal: res.signal ?? null, stdout, stderr, error: res.error };
}

 const GUARDS = [
   { name: "guard: secrets (self-test)", cmd: "node scripts/check-secrets.mjs --self-test", timeout: 60_000 },
   { name: "guard: secrets (live scan)", cmd: "node scripts/check-secrets.mjs", timeout: 120_000 },
   { name: "guard: docs", cmd: "node scripts/check-docs.mjs", timeout: 120_000 },
   { name: "guard: brand sync", cmd: "node scripts/check-brand-sync.mjs", timeout: 120_000 },
  { name: "guard: contrast", cmd: "node docs/tools/contrast-audit.mjs", timeout: 120_000 },
 ];
 
 const WEB = [
   { name: "web: lint", cmd: "pnpm lint", timeout: 300_000 },
   { name: "web: typecheck", cmd: "pnpm typecheck", timeout: 300_000 },
   { name: "web: test", cmd: "pnpm test", timeout: 300_000 },
   { name: "web: build", cmd: "pnpm build", timeout: 900_000 },
 ];
 
 const FUNCTIONS = [
   { name: "functions: typecheck", cmd: "npm run typecheck", timeout: 300_000 },
  { name: "functions: lint", cmd: "npm run lint", timeout: 300_000 },
   { name: "functions: test", cmd: "npm test", timeout: 300_000 },
  { name: "functions: build", cmd: "npm run build", timeout: 300_000 },
  { name: "functions: rules", cmd: "npm run test:rules", timeout: 600_000 },
  { name: "functions: integration", cmd: "npm run test:integration", timeout: 600_000 },
 ];

const steps = [
  ...GUARDS.map((s) => ({ ...s, cwd: ROOT })),
  ...(fast ? [] : WEB.map((s) => ({ ...s, cwd: ROOT }))),
  ...(fast ? [] : FUNCTIONS.map((s) => ({ ...s, cwd: join(ROOT, "functions") }))),
];

if (!existsSync(join(ROOT, "package.json"))) {
  console.error("verify-all: run from the repository root (no package.json here).");
  process.exit(3);
}

if (recordDir) {
  mkdirSync(join(ROOT, recordDir), { recursive: true });
}

const results = [];
const startedAll = new Date();
let aborted = false;

for (const step of steps) {
  if (aborted) {
    results.push({ ...step, ok: null, elapsed: 0, skipped: true });
    continue;
  }
  process.stdout.write(`\n▶ ${step.name}\n  $ ${step.cmd}\n`);
  const r = run(step.cmd, step.cwd, step.timeout);
  results.push({ ...step, ...r, skipped: false });

  const tail = (r.stdout || r.stderr || "").trim().split("\n").slice(-6).join("\n");
  if (tail) process.stdout.write(tail.split("\n").map((l) => `  │ ${l}`).join("\n") + "\n");

  if (recordDir) {
    const header = [
      `# ${step.name}`,
      `command: ${step.cmd}`,
      `cwd: ${relative(ROOT, step.cwd) || "."}`,
      `started: ${new Date(Date.now() - r.elapsed).toISOString()}`,
      `duration_ms: ${r.elapsed}`,
      `exit: ${r.status}`,
      `recorded_by: scripts/verify-all.mjs`,
      "",
    ].join("\n");
    writeFileSync(join(ROOT, recordDir, `${slug(step.name)}.log`), header + (r.stdout ?? "") + (r.stderr ?? ""), "utf8");
  }

  if (!r.ok) {
    if (r.error && r.error.code === "ETIMEDOUT") {
      process.stdout.write(`  ✗ timed out after ${step.timeout} ms\n`);
    } else {
      process.stdout.write(`  ✗ exit ${r.status}${r.signal ? ` (signal ${r.signal})` : ""}\n`);
    }
    if (!keepGoing) {
      aborted = true;
      process.stdout.write("\n(further steps skipped — use --continue to run them all)\n");
    }
  } else {
    process.stdout.write(`  ✓ ${r.elapsed} ms\n`);
  }
}

// ---------------------------------------------------------------- summary
const pad = (s, n) => String(s).padEnd(n);
const totalMs = Date.now() - startedAll.getTime();
const failed = results.filter((r) => r.ok === false);
const passed = results.filter((r) => r.ok === true);
const skipped = results.filter((r) => r.skipped);

console.log("\n┌" + "─".repeat(46) + "┬" + "─".repeat(9) + "┬" + "─".repeat(10) + "┐");
console.log("│ " + pad("step", 45) + "│ " + pad("result", 8) + "│ " + pad("wall", 9) + "│");
console.log("├" + "─".repeat(46) + "┼" + "─".repeat(9) + "┼" + "─".repeat(10) + "┤");
for (const r of results) {
  const state = r.skipped ? "skipped" : r.ok ? "pass" : "FAIL";
  const wall = r.skipped ? "—" : `${(r.elapsed / 1000).toFixed(1)} s`;
  console.log("│ " + pad(r.name, 45) + "│ " + pad(state, 8) + "│ " + pad(wall, 9) + "│");
}
console.log("└" + "─".repeat(46) + "┴" + "─".repeat(9) + "┴" + "─".repeat(10) + "┘");
console.log(
  `\n${passed.length} passed · ${failed.length} failed · ${skipped.length} skipped · total ${(totalMs / 1000).toFixed(1)} s`,
);

if (recordDir) {
   const summary = {
     recordedBy: "scripts/verify-all.mjs",
     startedAt: startedAll.toISOString(),
     finishedAt: new Date().toISOString(),
     totalMs,
     node: process.version,
    nodeVersionSupported: process.version === "v24.4.1",
     platform: `${process.platform}-${process.arch}`,
    gitCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout?.trim() || null,
    gitDirty: spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).stdout?.trim() || "",
    lockfileHashes: {
      web: createHash("sha256").update(readFileSync(join(ROOT, "pnpm-lock.yaml"))).digest("hex"),
      functions: createHash("sha256").update(readFileSync(join(ROOT, "functions/package-lock.json"))).digest("hex"),
    },
    buildId: existsSync(join(ROOT, "apps/web/.next/BUILD_ID"))
      ? readFileSync(join(ROOT, "apps/web/.next/BUILD_ID"), "utf8").trim()
      : null,
     selection: fast ? "fast (guards only)" : "full",
    steps: results.map((r) => ({
      name: r.name,
      command: r.cmd,
      cwd: relative(ROOT, r.cwd) || ".",
      exitCode: r.skipped ? null : r.status,
      skipped: Boolean(r.skipped),
      ok: r.ok,
      durationMs: r.elapsed,
      log: r.skipped ? null : `${recordDir}/${slug(r.name)}.log`.replace(/\\/g, "/"),
      tail: (r.stdout || r.stderr || "").trim().split("\n").slice(-12).join("\n"),
    })),
  };
  writeFileSync(join(ROOT, recordDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log(`\nrecorded: ${recordDir}/ (${summary.steps.length} logs + summary.json)`);
}

if (failed.length) {
  console.log("\nFailed:");
  for (const f of failed) console.log(`  - ${f.name} (${f.cmd})`);
}

process.exit(failed.length === 0 ? 0 : 1);
