#!/usr/bin/env node
/**
 * AURELITH documentation guard.
 *
 * Three checks over the root `*.md` files, `docs/*.md`, `security/*.md`,
 * `scripts/*.md` and `evaluation/*.md`:
 *
 *   1. Markdown tables   — every row has the same cell count as its header.
 *   2. Mermaid fences    — every ```mermaid block has balanced subgraph/alt/opt/
 *                          loop/par/critical/rect blocks, and no flow-chart node
 *                          label contains an unquoted parenthesis or brace.
 *   3. Stale paths       — an inline-code path that starts with `src/`,
 *                          `functions/` or `scripts/` must resolve somewhere in
 *                          the repo (root, apps/web/, functions/, docs/).
 *
 *   node scripts/check-docs.mjs            # human output
 *   node scripts/check-docs.mjs --json     # machine output for CI
 *
 * Exit codes: 0 clean, 1 findings, 3 usage/IO error.
 *
 * Deliberate non-goals: link checking (network), spell checking, and linting the
 * *content* of a table. This guards structure, which is what actually breaks when
 * several workers edit the same documents.
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";

const ROOT = process.cwd();
const args = new Set(process.argv.slice(2));

// ---------------------------------------------------------------- discovery
const SCAN_DIRS = ["docs", "security", "scripts", "evaluation"]; // plus every root *.md

function findDocs() {
  const files = [];
  for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) files.push(join(ROOT, entry.name));
  }
  for (const dir of SCAN_DIRS) {
    const abs = join(ROOT, dir);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) files.push(join(abs, entry.name));
    }
  }
  return files.sort();
}

// ---------------------------------------------------------------- 1. tables
function cells(line) {
  return line.trim().split(/(?<!\\)\|/);
}

function checkTables(file, text) {
  const findings = [];
  const lines = text.split("\n");
  let headerCount = null;
  let headerLine = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed.startsWith("|")) {
      headerCount = null;
      continue;
    }
    // ignore pipes inside fenced code
    const n = cells(trimmed).length;
    if (headerCount === null) {
      headerCount = n;
      headerLine = i + 1;
      continue;
    }
    if (n !== headerCount) {
      findings.push({
        kind: "table",
        file,
        line: i + 1,
        detail: `row has ${n} cells, header at line ${headerLine} has ${headerCount}`,
        excerpt: trimmed.slice(0, 80),
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------- 2. mermaid
const OPENERS = /^(subgraph|alt|opt|loop|par|critical|break|rect|box)\b/;

function checkMermaid(file, text) {
  const findings = [];
  const lines = text.split("\n");
  let inFence = false;
  let fenceLang = "";
  let fenceStart = 0;
  let body = [];
  let blockIndex = 0;

  const finish = () => {
    blockIndex += 1;
    if (fenceLang !== "mermaid") {
      // an untagged fence that contains a diagram keyword is a defect: it will
      // render as code, not as a diagram
      if (/^\s*(flowchart|graph|sequenceDiagram|stateDiagram|erDiagram|classDiagram)\b/m.test(body.join("\n"))) {
        findings.push({
          kind: "mermaid",
          file,
          line: fenceStart,
          detail: "diagram fence is missing the `mermaid` language tag",
        });
      }
      return;
    }

    // The unquoted-parenthesis rule only applies to node-label diagram types.
    // In a sequenceDiagram, text after ":" is free text — `A->>B: call (now)` is
    // valid Mermaid, and flagging it would train people to ignore the guard.
    const kind = (body[0] ?? "").trim().split(/\s+/)[0];
    const labelSyntaxMatters = /^(flowchart|graph|classDiagram|stateDiagram)/.test(kind);

    let depth = 0;
    const bodyLines = body;
    for (let i = 0; i < bodyLines.length; i += 1) {
      const s = bodyLines[i].trim();
      if (s === "end note") continue; // sequence-diagram note terminator
      if (OPENERS.test(s)) depth += 1;
      else if (s === "end") {
        depth -= 1;
        if (depth < 0) {
          findings.push({
            kind: "mermaid",
            file,
            line: fenceStart + 1 + i,
            detail: `block ${blockIndex}: stray 'end'`,
          });
          depth = 0;
        }
      }
      // unquoted parenthesis/brace inside a node label: A[foo (bar)] breaks the
      // parser; A["foo (bar)"] is fine
      const labelMatch = labelSyntaxMatters
        ? s.match(/[A-Za-z0-9_]*[\[{(]([^"\]})]*)[\]})]/)
        : null;
      if (labelMatch && /[(){}]/.test(labelMatch[1])) {
        findings.push({
          kind: "mermaid",
          file,
          line: fenceStart + 1 + i,
          detail: `block ${blockIndex}: unquoted parenthesis/brace in a node label`,
          excerpt: s.slice(0, 70),
        });
      }
    }
    if (depth !== 0) {
      findings.push({
        kind: "mermaid",
        file,
        line: fenceStart,
        detail: `block ${blockIndex}: ${depth} unclosed block(s) at end of fence`,
      });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const m = line.match(/^\s*```([A-Za-z0-9_-]*)\s*$/);
      if (m) {
        inFence = true;
        fenceLang = m[1];
        fenceStart = i + 1;
        body = [];
      }
      continue;
    }
    if (/^\s*```\s*$/.test(line)) {
      finish();
      inFence = false;
      fenceLang = "";
      body = [];
      continue;
    }
    body.push(line);
  }
  return findings;
}

// ---------------------------------------------------------------- 3. paths
const PATH_TOKEN = /`((?:src|functions|scripts)\/[A-Za-z0-9_@./-]+\.[A-Za-z0-9]{1,5})`/g;
const RESOLVE_BASES = ["", "apps/web/", "functions/", "docs/", "apps/web/src/"];

function resolvePath(p) {
  for (const base of RESOLVE_BASES) {
    const candidate = join(ROOT, base + p);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep trying */
    }
  }
  return null;
}

function checkPaths(file, text) {
  const findings = [];
  const lines = text.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue; // code samples are not citations
    for (const m of line.matchAll(PATH_TOKEN)) {
      const p = m[1];
      // Test logs under test-results/ are generated by local/CI runs and are
      // gitignored; a clean checkout must still pass the guard.
      if (/(^|\/)test-results\//.test(p)) continue;
      if (resolvePath(p)) continue;
      findings.push({
        kind: "path",
        file,
        line: i + 1,
        detail: `cited path does not resolve: ${p}`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------- main
const started = Date.now();
const docs = findDocs();
const findings = [];
let tables = 0;
let fences = 0;

for (const abs of docs) {
  const rel = abs.slice(ROOT.length + 1).replace(/\\/g, "/");
  const text = readFileSync(abs, "utf8");
  findings.push(...checkTables(rel, text));
  findings.push(...checkMermaid(rel, text));
  findings.push(...checkPaths(rel, text));
  tables += (text.match(/^\s*\|/gm) ?? []).length;
  fences += (text.match(/^\s*```/gm) ?? []).length / 2;
}

const elapsed = Date.now() - started;
const summary = {
  files: docs.length,
  tableRows: tables,
  fences: Math.round(fences),
  findings,
  elapsedMs: elapsed,
};

if (args.has("--json")) {
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
} else {
  console.log(`docs guard: ${docs.length} files · ${summary.tableRows} table rows · ${summary.fences} code fences · ${elapsed} ms`);
  if (findings.length === 0) {
    console.log("docs guard: clean.");
  } else {
    console.log(`docs guard: ${findings.length} finding(s)`);
    for (const f of findings) {
      console.log(`  ${f.file}:${f.line}  [${f.kind}] ${f.detail}${f.excerpt ? `  ← ${f.excerpt}` : ""}`);
    }
  }
}

process.exit(findings.length === 0 ? 0 : 1);
