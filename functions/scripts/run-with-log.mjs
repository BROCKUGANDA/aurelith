/**
 * Runs an npm script while tee-ing everything it prints to
 * `test-results/<name>.log`, stamped with start/end timestamps and the exit code.
 *
 * Every suite claim must be backed by one of these artifacts. npm does not set a
 * usable shell PATH in this environment, so the wrapper re-invokes npm via
 * `process.execPath` + `npm_execpath` (absolute paths, no shell).
 */

import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const [logName, innerScript] = process.argv.slice(2);
if (logName === undefined || innerScript === undefined) {
  console.error("usage: node scripts/run-with-log.mjs <logName> <npm-script>");
  process.exit(2);
}

const resultsDir = resolve(process.cwd(), "test-results");
mkdirSync(resultsDir, { recursive: true });
const logPath = resolve(resultsDir, `${logName}.log`);
const log = createWriteStream(logPath, { flags: "w" });

const startedAt = new Date().toISOString();
const header = `# run: ${logName}\n# script: ${innerScript}\n# started: ${startedAt}\n\n`;
log.write(header);
process.stdout.write(header);

const npmCli = process.env["npm_execpath"];
const nodeExec = process.env["npm_node_execpath"] ?? process.execPath;
const command = npmCli === undefined ? "npm" : nodeExec;
const args =
  npmCli === undefined
    ? ["--silent", "run", innerScript]
    : [npmCli, "--silent", "run", innerScript];

process.stdout.write(`# exec: ${command} ${args.join(" ")}\n\n`);
log.write(`# exec: ${command} ${args.join(" ")}\n\n`);

const child = spawn(command, args, {
  stdio: ["ignore", "pipe", "pipe"],
  // Only needed for the fallback path where npm must be resolved via PATHEXT.
  shell: npmCli === undefined,
  env: process.env,
});

child.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  log.write(chunk);
});
child.stderr.on("data", (chunk) => {
  process.stderr.write(chunk);
  log.write(chunk);
});

child.on("error", (error) => {
  const message = `\n# spawn error: ${error.message}\n`;
  process.stderr.write(message);
  log.end(message);
  process.exitCode = 1;
});

child.on("close", (code, signal) => {
  const footer = `\n# finished: ${new Date().toISOString()}\n# exit: ${code ?? "null"}${
    signal === null ? "" : ` signal: ${signal}`
  }\n`;
  log.end(footer);
  process.stdout.write(footer);
  process.exitCode = code ?? 1;
});
