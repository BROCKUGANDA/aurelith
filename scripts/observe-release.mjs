#!/usr/bin/env node
import { writeFileSync } from "node:fs";

const baseUrl = process.env.SMOKE_BASE_URL;
if (!baseUrl) throw new Error("SMOKE_BASE_URL is required");
const seconds = Number(process.env.AURELITH_OBSERVATION_SECONDS ?? "900");
const intervalMs = Number(process.env.AURELITH_OBSERVATION_INTERVAL_MS ?? "30000");
if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1800) {
  throw new Error("AURELITH_OBSERVATION_SECONDS must be between 1 and 1800");
}
if (!Number.isInteger(intervalMs) || intervalMs < 1000) {
  throw new Error("AURELITH_OBSERVATION_INTERVAL_MS must be at least 1000");
}

const checks = [];
const deadline = Date.now() + seconds * 1000;
let failure = null;
while (Date.now() < deadline) {
  for (const path of ["/", "/auth/sign-in", "/app/evaluations"]) {
    try {
      const response = await fetch(new URL(path, baseUrl), { redirect: "manual", signal: AbortSignal.timeout(15_000) });
      const record = {
        at: new Date().toISOString(),
        path,
        status: response.status,
        location: response.headers.get("location"),
        strictTransportSecurity: response.headers.get("strict-transport-security"),
        contentSecurityPolicy: response.headers.get("content-security-policy") !== null,
      };
      checks.push(record);
      if (response.status < 200 || response.status >= 400) {
        failure = record;
        break;
      }
      if (path === "/" && (record.strictTransportSecurity === null || !record.contentSecurityPolicy)) {
        failure = { ...record, reason: "missing_security_headers" };
        break;
      }
    } catch (error) {
      failure = { at: new Date().toISOString(), path, error: error instanceof Error ? error.message : String(error) };
      break;
    }
  }
  if (failure !== null) break;
  const remaining = deadline - Date.now();
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)));
}

const result = {
  baseUrl,
  startedAt: checks[0]?.at ?? new Date().toISOString(),
  finishedAt: new Date().toISOString(),
  requestedSeconds: seconds,
  checkCount: checks.length,
  passed: failure === null,
  failure,
  checks,
};
const output = process.env.AURELITH_OBSERVATION_OUTPUT;
if (output) writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (failure !== null) process.exitCode = 1;
