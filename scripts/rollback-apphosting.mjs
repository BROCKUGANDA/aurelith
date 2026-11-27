#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const target = value("--to");
if (!target || !/^[0-9a-f]{7,40}$/i.test(target))
  throw new Error(
    "Usage: node scripts/rollback-apphosting.mjs --to <approved-full-or-short-commit-sha>",
  );
if (process.env.ROLLBACK_CONFIRMED !== "yes")
  throw new Error("Set ROLLBACK_CONFIRMED=yes only after incident approval");
const project = process.env.FIREBASE_PROJECT_ID;
const backend = process.env.APPHOSTING_BACKEND_ID ?? "aurelith-web";
if (!project) throw new Error("Missing FIREBASE_PROJECT_ID");
const result = spawnSync(
  "firebase",
  ["apphosting:rollouts:create", backend, "--git-commit", target, "--project", project],
  { stdio: "inherit", shell: false },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(
  `Rollback rollout requested for ${target}. Verify it becomes ACTIVE, then run scripts/smoke-firebase.mjs.`,
);
