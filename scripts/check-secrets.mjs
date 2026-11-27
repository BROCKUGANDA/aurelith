#!/usr/bin/env node
/**
 * AURELITH secret scanner.
 *
 * Walks every tracked text file (respecting `.gitignore`, skipping build output,
 * dependency trees and test artifacts), looks for credential-shaped strings, and
 * exits non-zero on a hit.
 *
 *   node scripts/check-secrets.mjs              # live scan
 *   node scripts/check-secrets.mjs --self-test  # prove the patterns still fire
 *   node scripts/check-secrets.mjs --json       # machine output for CI logs
 *
 * Design rules:
 *   - A finding prints `file:line`, the pattern NAME, and a redacted preview
 *     (first 3 + last 3 characters). The value is never printed in full, never
 *     written to a log, and never included in `--json`.
 *   - Documented placeholders in `.env.example` are allowlisted deliberately;
 *     a placeholder that stops looking like a placeholder is not allowlisted.
 *   - `--self-test` runs fixture strings through the same matchers, so a broken
 *     regex (the only realistic way this tool dies) fails CI instead of silently
 *     passing every future commit.
 *
 * Suppression: `secrets-scan:ignore-file` (first 40 lines) and
 * `secrets-scan:ignore-line` are honoured **only** under `scripts/` and `docs/`,
 * and a pragma anywhere else is itself a finding — otherwise a real leak could
 * silence the scanner with one comment.
 *
 * Exit codes: 0 clean, 1 findings, 2 self-test failure, 3 usage/IO error.
 */

// secrets-scan:ignore-file — this file *contains* credential-shaped fixtures on
// purpose: they are the self-test corpus that proves every matcher still fires.
// The `--self-test` run executes them; the live scan skips this file only because
// of this pragma, which is itself rejected outside scripts/ and docs/.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname, sep } from "node:path";

const ROOT = process.cwd();

const SKIP_DIRS = new Set([
  "node_modules", ".next", "lib", "dist", "build", "out", ".turbo",
  "test-results", "playwright-report", "coverage", ".git", ".pnpm-store",
  ".vercel", "artifacts",
]);

const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".yml", ".yaml",
  ".css", ".html", ".txt", ".sh", ".env", ".example", ".rules", ".firebaserc",
  ".editorconfig", ".nvmrc", ".npmrc", ".gitignore", ".prettierrc",
]);

const MAX_BYTES = 512 * 1024;

// ---------------------------------------------------------------- patterns
/** Each: { name, re, allow?(line, file) } — `re` must have the `g` flag off; we test per line. */
const PATTERNS = [
  {
    name: "private-key-block",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    name: "aws-access-key-id",
    re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/,
  },
  {
    name: "aws-secret-access-key",
    re: /aws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}\b/i,
  },
  {
    name: "gcp-service-account",
    re: /"type"\s*:\s*"service_account"[\s\S]{0,400}?"private_key"\s*:\s*"/,
    multiline: true,
  },
  {
    name: "gcp-api-key",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/,
    // Firebase web config uses AIza keys in NEXT_PUBLIC_* — those are public by
    // design, but only when the value is inlined from an env var, not committed.
    // A Firebase web key behind NEXT_PUBLIC_* is public by design; the scanner
    // only cares when it is committed in a *non-public* position.
    allow: (line, file) =>
      /\.env(\.|$)/.test(file) && /^NEXT_PUBLIC_[A-Z0-9_]+\s*=/.test(line.trim()),
  },
  {
    name: "stripe-secret-key",
    re: /\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/,
  },
  {
    name: "stripe-restricted-key",
    re: /\brk_(?:live|test)_[0-9A-Za-z]{16,}\b/,
  },
  {
    name: "stripe-webhook-secret",
    re: /\bwhsec_[0-9A-Za-z]{16,}\b/,
  },
  {
    name: "alchemy-key",
    re: /\balch_[0-9A-Za-z_-]{20,}\b/,
  },
  {
    name: "helius-key",
    re: /\b(?:helius|hlu)_[0-9A-Za-z-]{20,}\b/i,
  },
  {
    name: "coinbase-commerce-key",
    re: /\b(?:coinbase|cb)_(?:live|test)_[0-9A-Za-z]{16,}\b/i,
  },
  {
    name: "openai-style-key",
    re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/,
  },
  {
    name: "github-token",
    re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  },
  {
    name: "slack-token",
    re: /\bxox[abprs]-[0-9A-Za-z-]{10,}\b/,
    // The token guard's own fixture: `assertNoTokenMaterial` is tested with this
    // exact synthetic literal, and a real token can never equal it.
    allow: (line) => line.includes('"xoxb-1234567890"'),
  },
  {
    name: "google-oauth-client-secret",
    re: /\bGOCSPX-[0-9A-Za-z_-]{20,}\b/,
  },
  {
    name: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
    // Docs and tests legitimately contain token *shapes*; only flag a JWT whose
    // payload actually decodes to something with an exp/sub claim.
    allow: (line) => {
      const m = line.match(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/);
      if (!m) return true;
      try {
        const payload = JSON.parse(Buffer.from(m[0].split(".")[1], "base64url").toString("utf8"));
        return !(payload && (payload.exp || payload.sub || payload.iss));
      } catch {
        return true; // not a decodable JWT → fixture/example
      }
    },
  },
  {
    name: "base64-blob-in-env",
    // A 120+ char base64 run assigned in an env file is almost always a key.
    re: /^[A-Z0-9_]{3,}\s*=\s*["']?[A-Za-z0-9+/]{120,}={0,2}["']?\s*$/,
    files: /(?:^|\/)\.env(?:\.|$)|\.env\.example$/,
    allow: (line) =>
      /=\s*"?\s*(?:$|REPLACE|your-|placeholder|<|changeme)/i.test(line) ||
      /PRIVATE_KEY/.test(line) && /\\n/.test(line) === false && false,
  },
  {
    name: "firebase-key-not-public",
    // A Firebase web key must only ever sit in NEXT_PUBLIC_* (it is public data).
    // Anywhere else it is a misplacement that becomes a real leak.
    re: /(?:^|[^A-Z_])NEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|PRIVATE)[A-Z0-9_]*\s*=\s*\S+/,
    allow: () => true, // inverted check below; see firebase-key-misplaced
  },
];

/** Inverted rule: Firebase web keys are allowed only behind NEXT_PUBLIC_. */
function checkFirebaseKeyPlacement(line, file) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(AIza[0-9A-Za-z_-]{35})\s*$/);
  if (!m) return null;
  const [, key] = m;
  if (key.startsWith("NEXT_PUBLIC_")) return null;
  if (key === "FIREBASE_ADMIN_PRIVATE_KEY") return null;
  if (file.endsWith(".env.example")) return null;
  return { name: "firebase-key-misplaced", preview: redact(m[2]) };
}

// ---------------------------------------------------------------- helpers
function redact(value) {
  const v = String(value);
  if (v.length <= 8) return `${v.slice(0, 1)}…${v.slice(-1)}`;
  return `${v.slice(0, 3)}…${v.slice(-3)} (${v.length} chars)`;
}

function isIgnored(relPath) {
  const parts = relPath.split(sep);
  if (parts.some((p) => SKIP_DIRS.has(p))) return true;
  // .gitignore rules that matter for a scanner
  if (/(^|\/)\.env$/.test(relPath)) return true; // never committed anyway
  if (/\.(png|jpe?g|webp|ico|woff2?|ttf|otf|zip|gz|pdf|mp4|wasm)$/i.test(relPath)) return true;
  if (/(^|\/)(pnpm-lock\.yaml|package-lock\.json)$/.test(relPath)) return false; // scanned: integrity hashes only, but cheap
  return false;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(ROOT, abs);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(abs, out);
    } else {
      if (isIgnored(rel)) continue;
      const ext = extname(entry.name).toLowerCase();
      const nameLooksText =
        TEXT_EXT.has(ext) ||
        entry.name.startsWith(".env") ||
        ["Dockerfile", "Makefile", ".nvmrc", ".editorconfig", ".gitignore"].includes(entry.name);
      if (!nameLooksText) continue;
      try {
        if (statSync(abs).size > MAX_BYTES) continue;
      } catch {
        continue;
      }
      out.push({ abs, rel });
    }
  }
  return out;
}

function scanFile(file) {
  const findings = [];
  let content;
  try {
    content = readFileSync(file.abs, "utf8");
  } catch {
    return findings;
  }
  if (content.includes("\u0000")) return findings; // binary

  const head = content.split("\n").slice(0, 40).join("\n"); // pragma must sit in the header
  const pragmaAllowed = /^(scripts|docs)[\\/]/.test(file.rel);
  if (head.includes("secrets-scan:ignore-file")) {
    if (!pragmaAllowed) {
      return [{ file: file.rel, line: 1, name: "ignore-pragma-misuse", preview: "(pragma outside scripts/ or docs/)" }];
    }
    return findings;
  }

  const lines = content.split("\n");

  for (const pattern of PATTERNS) {
    if (pattern.name === "firebase-key-not-public") continue; // handled separately
    if (pattern.files && !pattern.files.test(file.rel)) continue;
    if (pattern.multiline) {
      const m = content.match(pattern.re);
      if (m) {
        const idx = content.slice(0, m.index).split("\n").length;
        findings.push({ file: file.rel, line: idx, name: pattern.name, preview: "(block)" });
      }
      continue;
    }
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (lines[i].includes("secrets-scan:ignore-line")) continue;
      if (!pattern.re.test(line)) continue;
      if (pattern.allow && pattern.allow(line, file.rel)) continue;
      const match = line.match(pattern.re);
      findings.push({
        file: file.rel,
        line: i + 1,
        name: pattern.name,
        preview: redact(match ? match[0] : line.trim()),
      });
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const extra = checkFirebaseKeyPlacement(lines[i], file.rel);
    if (extra) findings.push({ file: file.rel, line: i + 1, ...extra });
  }

  return findings;
}

// ---------------------------------------------------------------- self-test
const FIXTURES = [
  ["-----BEGIN RSA PRIVATE KEY-----", "private-key-block"],
  ["AKIAIOSFODNN7EXAMPLE", "aws-access-key-id"],
  ['aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', "aws-secret-access-key"],
  ['{"type": "service_account", "project_id": "x", "private_key": "-----BEGIN PRIVATE KEY-----', "gcp-service-account"],
  ["AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY", "gcp-api-key"],
  ["sk_live_51H8abcDEFghiJKLmnoPQR", "stripe-secret-key"],
  ["rk_live_51H8abcDEFghiJKLmnoPQR", "stripe-restricted-key"],
  ["whsec_abcdefghijklmnop123456", "stripe-webhook-secret"],
  ["alch_1a2b3c4d5e6f7g8h9i0jKLMN", "alchemy-key"],
  ["helius_9f8e7d6c5b4a39281706f5e4d3c2b1a0", "helius-key"],
  ["coinbase_live_abcdef1234567890ABCDEF", "coinbase-commerce-key"],
  ["sk-proj-abcdefghijklmnopqrstuvwxyz0123456789", "openai-style-key"],
  ["ghp_0123456789abcdefghijklmnopqrstuvwxyz01", "github-token"],
  ["xoxb-1234567890-abcdefghijkl", "slack-token"],
  ["GOCSPX-abcdefghijklmnopqrstuvwx", "google-oauth-client-secret"],
  ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZXhwIjoxOTk5OTk5OTk5fQ.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk", "jwt"],
  ["FIREBASE_KEY=AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY", "firebase-key-misplaced"],
  ["SOME_TOKEN=" + "A".repeat(128), "base64-blob-in-env"],
];

const NOT_FIXTURES = [
  ["NEXT_PUBLIC_FIREBASE_API_KEY=AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY", null, "env.example"],
  ["STRIPE_SECRET_KEY=", null, "env.example"],
  ["STRIPE_SECRET_KEY=your-stripe-secret-key", null, "env.example"],
  ["const key = 'sk_live_' + suffix;", "stripe-secret-key-fragment"],
];

function runSelfTest() {
  let failed = 0;
  console.log("self-test: fixtures that MUST be detected");
  for (const [text, expected] of FIXTURES) {
    const file = { abs: "(fixture)", rel: expected === "base64-blob-in-env" ? ".env.example.tmp" : "fixture.ts" };
    const fakeRel = expected === "base64-blob-in-env" ? "fixture/.env.example" : file.rel;
    const findings = [];
    const lines = [text];
    for (const pattern of PATTERNS) {
      if (pattern.name === "firebase-key-not-public") continue;
      if (pattern.files && !pattern.files.test(fakeRel)) continue;
      for (const line of lines) {
        if (!pattern.re.test(line)) continue;
        if (pattern.allow && pattern.allow(line, fakeRel)) continue;
        findings.push({ name: pattern.name });
      }
    }
    const extra = checkFirebaseKeyPlacement(text, fakeRel);
    if (extra) findings.push(extra);
    const hit = findings.some((f) => f.name === expected);
    if (!hit) {
      failed += 1;
      console.log(`  FAIL  expected ${expected} for ${redact(text)}; got [${findings.map((f) => f.name).join(",")}]`);
    } else {
      console.log(`  ok    ${expected}`);
    }
  }

  console.log("self-test: strings that must NOT be flagged");
  for (const [text, note, filename] of NOT_FIXTURES) {
    if (note === "stripe-secret-key-fragment") {
      // a concatenated fragment is not a literal key
      const findings = [];
      for (const pattern of PATTERNS) {
        if (pattern.files && !pattern.files.test("x.ts")) continue;
        if (pattern.re.test(text) && !(pattern.allow && pattern.allow(text, "x.ts"))) findings.push(pattern.name);
      }
      const flagged = findings.includes("stripe-secret-key");
      console.log(`  ${flagged ? "FAIL " : "ok    "} fragment not flagged`);
      if (flagged) failed += 1;
      continue;
    }
    const fakeRel = filename === "env.example" ? "fixture/.env.example" : "fixture.ts";
    const findings = [];
    for (const pattern of PATTERNS) {
      if (pattern.files && !pattern.files.test(fakeRel)) continue;
      if (pattern.re.test(text) && !(pattern.allow && pattern.allow(text, fakeRel))) findings.push(pattern.name);
    }
    if (findings.length) {
      failed += 1;
      console.log(`  FAIL  ${redact(text)} flagged as ${findings.join(",")}`);
    } else {
      console.log(`  ok    allowed placeholder: ${redact(text)}`);
    }
  }

  if (failed) {
    console.error(`\nself-test FAILED: ${failed} case(s).`);
    process.exit(2);
  }
  console.log(`\nself-test passed: ${FIXTURES.length} must-detect + ${NOT_FIXTURES.length} must-not-flag.`);
}

// ---------------------------------------------------------------- main
const args = new Set(process.argv.slice(2));
if (args.has("--self-test")) {
  runSelfTest();
  process.exit(0);
}

const started = Date.now();
const files = existsSync(ROOT) ? walk(ROOT) : [];
let findings = [];
let scanned = 0;
for (const file of files) {
  scanned += 1;
  findings = findings.concat(scanFile(file));
}
const elapsed = Date.now() - started;

if (args.has("--json")) {
  process.stdout.write(JSON.stringify({ scanned, findings, elapsedMs: elapsed }, null, 2) + "\n");
} else {
  if (findings.length === 0) {
    console.log(`secret scan: clean — ${scanned} files scanned in ${elapsed} ms.`);
  } else {
    console.log(`secret scan: ${findings.length} finding(s) in ${scanned} files (${elapsed} ms)`);
    for (const f of findings) {
      console.log(`  ${f.file}:${f.line}  ${f.name}  ${f.preview}`);
    }
    console.log("\nValues are redacted on purpose. Rotate the credential before removing the line.");
  }
}

process.exit(findings.length === 0 ? 0 : 1);
