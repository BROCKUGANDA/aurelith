#!/usr/bin/env node
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const project = process.env.FIREBASE_PROJECT_ID;
const channel = process.env.MONITORING_NOTIFICATION_CHANNEL;
if (!project || !channel)
  throw new Error(
    "Set FIREBASE_PROJECT_ID and MONITORING_NOTIFICATION_CHANNEL (projects/PROJECT/notificationChannels/ID)",
  );
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
};
const directory = mkdtempSync(join(tmpdir(), "aurelith-monitoring-"));
try {
  const metrics = JSON.parse(
    readFileSync(new URL("./logging-metrics.json", import.meta.url), "utf8"),
  );
  for (const metric of metrics) {
    const file = join(directory, `${metric.name}.json`);
    writeFileSync(file, JSON.stringify(metric));
    run("gcloud", [
      "logging",
      "metrics",
      "create",
      metric.name,
      `--config-from-file=${file}`,
      "--project",
      project,
    ]);
  }
  const policies = JSON.parse(readFileSync(new URL("./alerts.json", import.meta.url), "utf8"));
  for (const [index, policy] of policies.entries()) {
    policy.notificationChannels = [channel];
    const file = join(directory, `policy-${index}.json`);
    writeFileSync(file, JSON.stringify(policy));
    run("gcloud", [
      "alpha",
      "monitoring",
      "policies",
      "create",
      `--policy-from-file=${file}`,
      "--project",
      project,
    ]);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log(
  "Monitoring metrics and policies applied. Send a test notification and trigger a staging log before production sign-off.",
);
