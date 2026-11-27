#!/usr/bin/env node
/**
 * AURELITH brand-sync guard.
 *
 * Three checks that keep `brand-assets/` (the design source) and `apps/web` (the
 * consumer) from drifting apart:
 *
 *   1. Raster parity — every file in `apps/web/public` whose name also exists in
 *      `brand-assets/` must be **byte-identical** (sha256).
 *   2. Glyph parity — `apps/web/src/components/glyphs/index.tsx` must equal
 *      `brand-assets/glyph-components.tsx` **modulo the generated header**, so a
 *      glyph edit in one place cannot silently diverge from the other.
 *   3. Consumption report — every brand asset that nothing in `apps/web` reads is
 *      listed as pending (informational; `--strict` turns it into a failure).
 *
 *   node scripts/check-brand-sync.mjs
 *   node scripts/check-brand-sync.mjs --strict
 *
 * Exit codes: 0 clean (or warnings without --strict), 1 drift, 3 usage/IO error.
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename, extname, relative } from "node:path";

const ROOT = process.cwd();
const BRAND = join(ROOT, "brand-assets");
const PUBLIC = join(ROOT, "apps", "web", "public");
const SRC = join(ROOT, "apps", "web", "src");
const GLYPH_SRC = join(SRC, "components", "glyphs", "index.tsx");
const GLYPH_BRAND = join(BRAND, "glyph-components.tsx");

const strict = new Set(process.argv.slice(2)).has("--strict");

// ---------------------------------------------------------------- helpers
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

const sha256 = (abs) => createHash("sha256").update(readFileSync(abs)).digest("hex");

/** Strip a leading block comment so a generated header can differ harmlessly. */
function stripLeadingComment(text) {
  const trimmed = text.replace(/^\uFEFF/, "").trimStart();
  if (!trimmed.startsWith("/**")) return trimmed;
  const end = trimmed.indexOf("*/");
  if (end === -1) return trimmed;
  return trimmed.slice(end + 2).trimStart();
}

// Assets that are consumed through code that never mentions the filename
// (geometry transcribed into a component). Keeping this map explicit is the
// point: "nobody references logo-symbol.svg" is true and yet the mark ships.
const CONSUMED_VIA = {
  "logo-symbol.svg": "apps/web/src/components/brand/svg-source.tsx (EMBLEM_ARCS)",
  "logo-primary-horizontal.svg": "apps/web/src/components/brand/svg-source.tsx (WORDMARK_PATHS, horizontal transform)",
  "logo-primary-stacked.svg": "apps/web/src/components/brand/svg-source.tsx (STACKED_WORDMARK_TRANSFORM)",
  "logo-mono-light.svg": "apps/web/src/components/brand/Logo.tsx (variant=\"mono\", currentColor)",
  "logo-mono-dark.svg": "apps/web/src/components/brand/Logo.tsx (variant=\"mono\", currentColor)",
  "logo-endorsement-horizontal.svg": "apps/web/src/components/brand/EndorsementLockup.tsx",
  "loading-emblem.svg": "apps/web/src/components/brand/LoadingEmblem.tsx + LoadingEmblem.module.css",
  "glyph-components.tsx": "apps/web/src/components/glyphs/index.tsx (byte-identical copy)",
  "favicon.svg": "apps/web/src/app/favicon.ico (rasterised)",
  "favicon.ico": "apps/web/src/app/favicon.ico (copied)",
  "app-icon.svg": "rasterised into brand-assets/raster/app-icon-*.png, two of which ship in apps/web/public",
};

/** Whole families consumed by a generator rather than by name. */
function consumedByFamily(rel) {
  if (/^brand-assets\/glyphs\/[a-z-]+\.svg$/.test(rel)) {
    return "generated into brand-assets/glyph-components.tsx (manifest input)";
  }
  if (/^brand-assets\/raster\/.+\.png$/.test(rel)) {
    const base = basename(rel);
    return publicNames.has(base) ? "copied into apps/web/public" : null;
  }
  return null;
}

// ---------------------------------------------------------------- checks
const findings = [];
const warnings = [];

// 1. raster parity
const publicFiles = walk(PUBLIC);
const brandByBase = new Map();
for (const abs of walk(BRAND)) {
  const base = basename(abs);
  if (!brandByBase.has(base)) brandByBase.set(base, []);
  brandByBase.get(base).push(abs);
}

let parityChecked = 0;
for (const pub of publicFiles) {
  const candidates = brandByBase.get(basename(pub)) ?? [];
  if (candidates.length === 0) {
    warnings.push(`${relative(ROOT, pub).replace(/\\/g, "/")} has no counterpart in brand-assets/ (unmanaged asset)`);
    continue;
  }
  parityChecked += 1;
  const pubHash = sha256(pub);
  const match = candidates.find((c) => sha256(c) === pubHash);
  if (!match) {
    const list = candidates.map((c) => relative(ROOT, c).replace(/\\/g, "/")).join(", ");
    findings.push(
      `raster drift: ${relative(ROOT, pub).replace(/\\/g, "/")} is not byte-identical to ${list} — regenerate from the SVG master`,
    );
  }
}

// 2. glyph parity (modulo generated header)
let glyphStatus = "skipped";
if (existsSync(GLYPH_SRC) && existsSync(GLYPH_BRAND)) {
  const a = stripLeadingComment(readFileSync(GLYPH_BRAND, "utf8"));
  const b = stripLeadingComment(readFileSync(GLYPH_SRC, "utf8"));
  if (a === b) {
    glyphStatus = "identical modulo header";
  } else if (readFileSync(GLYPH_BRAND, "utf8") === readFileSync(GLYPH_SRC, "utf8")) {
    glyphStatus = "byte-identical";
  } else {
    glyphStatus = "DRIFT";
    const aLines = a.split("\n");
    const bLines = b.split("\n");
    let firstDiff = 0;
    for (let i = 0; i < Math.max(aLines.length, bLines.length); i += 1) {
      if (aLines[i] !== bLines[i]) { firstDiff = i + 1; break; }
    }
    findings.push(
      `glyph drift: apps/web/src/components/glyphs/index.tsx differs from brand-assets/glyph-components.tsx at body line ${firstDiff} — regenerate one from the manifest`,
    );
  }
}

// 3. consumption
const sourceBlob = walk(SRC)
  .filter((p) => /\.(tsx?|css)$/.test(p))
  .map((p) => readFileSync(p, "utf8"))
  .join("\n");
const publicNames = new Set(publicFiles.map((p) => basename(p)));

const assets = walk(BRAND).filter((p) => extname(p) !== "" && basename(p) !== "README.md");
const pending = [];
const consumed = [];
for (const abs of assets) {
  const base = basename(abs);
  const rel = relative(ROOT, abs).replace(/\\/g, "/");
  const viaMap = CONSUMED_VIA[base] ?? consumedByFamily(rel);
  const inSource = sourceBlob.includes(base);
  const inPublic = publicNames.has(base);
  if (viaMap || inSource || inPublic) {
    consumed.push({ base, how: viaMap ?? (inSource ? "referenced by name in src" : "copied into apps/web/public") });
  } else {
    pending.push(relative(ROOT, abs).replace(/\\/g, "/"));
  }
}

// ---------------------------------------------------------------- report
const started = Date.now();
console.log(`brand sync: ${publicFiles.length} public files · ${parityChecked} parity-checked · ${assets.length} brand assets`);
console.log(`glyph module: ${glyphStatus}`);
console.log(`consumed: ${consumed.length} · pending: ${pending.length}`);

if (pending.length) {
  console.log("\npending (exist in brand-assets/, nothing in apps/web reads them):");
  for (const p of pending) console.log(`  ${p}`);
}
if (warnings.length) {
  console.log("\nwarnings:");
  for (const w of warnings) console.log(`  ${w}`);
}
if (findings.length) {
  console.log("\nfindings:");
  for (const f of findings) console.log(`  ${f}`);
}

const failed = findings.length > 0 || (strict && pending.length > 0);
console.log(`\nbrand sync: ${failed ? "FAILED" : "clean"} (${Date.now() - started} ms)`);
process.exit(failed ? 1 : 0);
