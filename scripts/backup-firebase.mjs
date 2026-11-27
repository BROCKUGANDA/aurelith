#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
};
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}`);
};

if (process.env.BACKUP_CONFIRMED !== "yes")
  throw new Error("Set BACKUP_CONFIRMED=yes after checking the target project and bucket");
const project = required("FIREBASE_PROJECT_ID");
const bucket = required("BACKUP_BUCKET");
const sourceBucket = required("STORAGE_BUCKET");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const prefix = `gs://${bucket}/${project}/${stamp}`;
const commands = [
  ["gcloud", ["firestore", "export", `${prefix}/firestore`, "--project", project]],
  ["gcloud", ["storage", "rsync", "--recursive", `gs://${sourceBucket}`, `${prefix}/storage`]],
];
for (const [command, args] of commands) run(command, args);
mkdirSync("artifacts/backups", { recursive: true });
const manifest = resolve("artifacts/backups", `${stamp}.json`);
writeFileSync(
  manifest,
  JSON.stringify({ project, prefix, commands, createdAt: new Date().toISOString() }, null, 2) +
    "\n",
);
console.log(`Backup complete. Manifest: ${manifest}`);
