#!/usr/bin/env node
const raw = process.env.SMOKE_BASE_URL;
if (!raw)
  throw new Error(
    "Missing SMOKE_BASE_URL (for example https://aurelith-web--aurelith-prod.us-central1.hosted.app)",
  );
const base = new URL(raw);
if (!["http:", "https:"].includes(base.protocol))
  throw new Error("SMOKE_BASE_URL must use HTTP(S)");
const checks = [
  { path: "/", text: "AURELITH" },
  { path: "/auth/sign-in", text: /sign in|welcome/i },
  {
    path: "/app/evaluations",
    text: /scientific evaluation|restoring your session|sign-in required|workspace/i,
  },
];
let failures = 0;
for (const check of checks) {
  try {
    const response = await fetch(new URL(check.path, base), {
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    const matches =
      typeof check.text === "string" ? body.includes(check.text) : check.text.test(body);
    if (!response.ok || !matches)
      throw new Error(`status ${response.status}; expected content ${check.text}`);
    console.log(`PASS ${check.path} (${response.status})`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${check.path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failures > 0) process.exit(1);
console.log(
  "Smoke checks passed. Authenticated inference and tenant data checks remain separate runbook gates.",
);
