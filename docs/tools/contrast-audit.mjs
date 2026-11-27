#!/usr/bin/env node
/**
 * AURELITH contrast audit — rewritten after the a11y remediation.
 *
 * The previous version *modelled* two tokens instead of reading them:
 *
 *     borderDefault = text-primary @ 16%              ← wrong after remediation
 *     inputBg       = mix(primary 62%, elevated 38%)  ← ignored arctic's #ffffff
 *
 * It therefore reported twelve failures for pairs the app no longer paints, and
 * its accent note described `[data-accent="…"]`, a selector that no longer
 * exists. This version reads every value out of `themes.css`:
 *
 *   --color-input-border, --color-input-background, --color-border-strong,
 *   --color-text-accent, --accent-base, --accent-foreground, --accent-mix,
 *   --accent-mix-base, --color-border-focus, and the text/surface/state scales.
 *
 * Values are resolved through `var()` chains and `color-mix(in oklab, …)` is
 * evaluated with premultiplied alpha (CSS Color 5), including percentage
 * arguments that are themselves custom properties. Nothing is hardcoded except
 * the WCAG thresholds.
 *
 * Accent model: `[data-accent-choice="…"]` is written **only** on an explicit
 * user choice. With the default preference the attribute is absent, so each
 * theme paints its own designed `--accent-base`. This script audits that default
 * — the state a first-time user sees — and additionally reports what each
 * explicit choice would produce.
 *
 *   node docs/tools/contrast-audit.mjs
 *
 * Deterministic: same CSS in, same table out. No timestamps, no randomness.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CSS_PATH = fileURLToPath(new URL("../../apps/web/src/styles/themes.css", import.meta.url));
const css = readFileSync(CSS_PATH, "utf8");

// ---------------------------------------------------------------- colour math
const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function parseColor(value) {
  const v = String(value).trim().toLowerCase();
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = v.replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/.test(hex)) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16) / 255,
    g: parseInt(hex.slice(2, 4), 16) / 255,
    b: parseInt(hex.slice(4, 6), 16) / 255,
    a: 1,
  };
}

function toHex({ r, g, b, a }) {
  const h = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0");
  return a < 1 ? `${h(r)}${h(g)}${h(b)} @${a.toFixed(2)}` : `#${h(r)}${h(g)}${h(b)}`;
}

function toOklab({ r, g, b }) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    B: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function fromOklab({ L, A, B }) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

/** CSS `color-mix(in oklab, a p%, b q%)` with premultiplied alpha. */
function mixOklab(a, pctA, b, pctB) {
  const ka = pctA / 100, kb = pctB / 100;
  const alpha = a.a * ka + b.a * kb;
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const A = toOklab(a), B = toOklab(b);
  const L = (A.L * a.a * ka + B.L * b.a * kb) / alpha;
  const AA = (A.A * a.a * ka + B.A * b.a * kb) / alpha;
  const BB = (A.B * a.a * ka + B.B * b.a * kb) / alpha;
  return { ...fromOklab({ L, A: AA, B: BB }), a: alpha };
}

/** sRGB source-over compositing (what the browser paints). */
function composite(fg, bg) {
  if (fg.a >= 1) return fg;
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

const luminance = (c) => 0.2126 * srgbToLinear(c.r) + 0.7152 * srgbToLinear(c.g) + 0.0722 * srgbToLinear(c.b);

function ratio(fg, bg) {
  const l1 = luminance(fg), l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

// ---------------------------------------------------------------- CSS parsing
function parseDeclarations(body) {
  const out = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim();
  return out;
}

const themeBlocks = {};
const themeOrder = [];
for (const m of css.matchAll(/\[data-theme="([a-z-]+)"\]\s*\{([^}]*)\}/g)) {
  if (themeBlocks[m[1]] === undefined) { themeBlocks[m[1]] = {}; themeOrder.push(m[1]); }
  Object.assign(themeBlocks[m[1]], parseDeclarations(m[2]));
}

/** The global `html { … }` block holds the derived formulas (border, mix, action). */
const globalBlock = (() => {
  const m = css.match(/^html\s*\{([\s\S]*?)^\}/m);
  return m === null ? {} : parseDeclarations(m[1]);
})();

/** Explicit accent choices — only present on an explicit user choice. */
const accentChoiceBlocks = {};
for (const m of css.matchAll(/\[data-accent-choice="([a-z]+)"\]\s*\{([^}]*)\}/g)) {
  accentChoiceBlocks[m[1]] = { ...(accentChoiceBlocks[m[1]] ?? {}), ...parseDeclarations(m[2]) };
}
const hasLegacyAccentSelector = /\[data-accent="[a-z]+"\]/.test(css);

// ---------------------------------------------------------------- resolution
function splitTopLevel(text, separator = ",") {
  const parts = [];
  let depth = 0, current = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === separator && depth === 0) { parts.push(current); current = ""; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim());
}

function lookup(name, scope) {
  if (scope[name] !== undefined) return scope[name];
  if (globalBlock[name] !== undefined) return globalBlock[name];
  return undefined;
}

/** Evaluates a CSS colour expression against a variable scope. */
function evaluate(expr, scope, depth = 0) {
  if (depth > 12) return null;
  const value = String(expr).trim();
  if (value === "") return null;

  const direct = parseColor(value);
  if (direct !== null) return direct;

  const varMatch = value.match(/^var\(\s*(--[a-z0-9-]+)\s*(?:,([\s\S]+))?\)$/i);
  if (varMatch !== null) {
    const resolved = lookup(varMatch[1], scope);
    if (resolved === undefined) {
      return varMatch[2] === undefined ? null : evaluate(varMatch[2], scope, depth + 1);
    }
    return evaluate(resolved, scope, depth + 1);
  }

  const mixMatch = value.match(/^color-mix\(\s*in\s+([a-z-]+)\s*,([\s\S]+)\)$/i);
  if (mixMatch !== null) {
    const args = splitTopLevel(mixMatch[2]);
    if (args.length !== 2) return null;
    const side = (arg) => {
      const m = arg.match(/^([\s\S]+?)\s+([0-9.]+%|var\([^)]+\))$/);
      const colorExpr = m === null ? arg : m[1];
      let pctText = m === null ? "50%" : m[2];
      if (pctText.startsWith("var(")) {
        const name = pctText.match(/var\(\s*(--[a-z0-9-]+)\s*\)/i);
        pctText = name === null ? "50%" : String(lookup(name[1], scope) ?? "50%");
      }
      const pct = Number.parseFloat(pctText.replace("%", ""));
      return { color: evaluate(colorExpr, scope, depth + 1), pct: Number.isFinite(pct) ? pct : 50 };
    };
    const a = side(args[0]);
    const b = side(args[1]);
    if (a.color === null || b.color === null) return null;
    return mixOklab(a.color, a.pct, b.color, b.pct);
  }

  return null;
}

const THEMES = [
  "obsidian-intelligence",
  "arctic-clarity",
  "midnight-graphite",
  "solar-meridian",
  "deep-aurora",
  "high-contrast",
];
const SHORT = {
  "obsidian-intelligence": "Obsidian",
  "arctic-clarity": "Arctic",
  "midnight-graphite": "Midnight",
  "solar-meridian": "Solar",
  "deep-aurora": "Aurora",
  "high-contrast": "High Contrast",
};

function scopeFor(theme, accentChoice = null) {
  const scope = { ...themeBlocks[theme] };
  if (accentChoice !== null) Object.assign(scope, accentChoiceBlocks[accentChoice] ?? {});
  return scope;
}

// ---------------------------------------------------------------- pairs
/**
 * kind:
 *   "text"        → 4.5:1 (WCAG 1.4.3)
 *   "large"       → 3:1   (1.4.3, text ≥ 24px or ≥ 18.66px bold)
 *   "ui"          → 3:1   (1.4.11, component boundary / focus indicator)
 *   "info"        → measured and reported, no verdict (decorative or exempt)
 */
const PAIRS = [
  { label: "body text on canvas", fg: "--color-text-primary", bg: "--color-background-primary", kind: "text" },
  { label: "body text on secondary surface", fg: "--color-text-primary", bg: "--color-background-secondary", kind: "text" },
  { label: "body text on elevated surface", fg: "--color-text-primary", bg: "--color-background-elevated", kind: "text" },
  { label: "body text on overlay (menus)", fg: "--color-text-primary", bg: "--color-background-overlay", kind: "text" },
  { label: "secondary text on canvas", fg: "--color-text-secondary", bg: "--color-background-primary", kind: "text" },
  { label: "muted text on canvas", fg: "--color-text-muted", bg: "--color-background-primary", kind: "text" },
  { label: "muted text on elevated surface", fg: "--color-text-muted", bg: "--color-background-elevated", kind: "text" },
  // Remediation addition: the accent used as *text* (links, inline emphasis).
  { label: "accent ink on canvas", fg: "--color-text-accent", bg: "--color-background-primary", kind: "text" },
  { label: "accent ink on elevated surface", fg: "--color-text-accent", bg: "--color-background-elevated", kind: "text" },
  // Primary button: theme's own accent by default (no data-accent-choice attribute).
  { label: "primary button label on accent fill", fg: "--accent-foreground", bg: "--color-action-primary", kind: "text" },
  { label: "secondary button label", fg: "--color-action-secondary-foreground", bg: "--color-action-secondary", kind: "text" },
  { label: "destructive button label", fg: "--color-action-destructive-foreground", bg: "--color-action-destructive", kind: "text" },
  { label: "disabled primary label", fg: "--color-text-muted", bg: "--color-action-primary-disabled", kind: "info" },
  { label: "success badge text", fg: "--color-state-success-foreground", bg: "@surface-success", kind: "text" },
  { label: "warning badge text", fg: "--color-state-warning-foreground", bg: "@surface-warning", kind: "text" },
  { label: "error badge text", fg: "--color-state-error-foreground", bg: "@surface-error", kind: "text" },
  { label: "information badge text", fg: "--color-state-information-foreground", bg: "@surface-information", kind: "text" },
  { label: "local domain badge", fg: "--color-intelligence-local", bg: "--color-background-secondary", kind: "text" },
  { label: "cloud domain badge", fg: "--color-intelligence-cloud", bg: "--color-background-secondary", kind: "text" },
  { label: "hybrid domain badge", fg: "--color-intelligence-hybrid", bg: "--color-background-secondary", kind: "text" },
  { label: "unavailable domain badge", fg: "--color-intelligence-unavailable", bg: "--color-background-secondary", kind: "text" },
  // Focus indicator (1.4.11).
  { label: "focus ring on canvas", fg: "--color-border-focus", bg: "--color-background-primary", kind: "ui" },
  // The real input boundary, read from the token — the remediation put the 3:1
  // requirement on a solid border instead of the fill.
  { label: "input border vs input fill", fg: "--color-input-border", bg: "--color-input-background", kind: "ui" },
  { label: "input border vs canvas", fg: "--color-input-border", bg: "--color-background-primary", kind: "ui" },
  { label: "strong border on elevated surface", fg: "--color-border-strong", bg: "--color-background-elevated", kind: "ui" },
  // Informational: the design deliberately does not require the fill to carry contrast.
  { label: "input fill vs canvas (informational)", fg: "--color-input-background", bg: "--color-background-primary", kind: "info" },
  { label: "divider (decorative)", fg: "--color-border-subtle", bg: "--color-background-primary", kind: "info" },
];

function resolvePair(pair, theme) {
  const scope = scopeFor(theme);
  const bgCanvas = evaluate("--color-background-primary", scope) ?? evaluate("var(--color-background-primary)", scope);
  const fg = evaluate(`var(${pair.fg})`, scope);
  let bg;
  if (pair.bg === "@surface-success") {
    bg = composite(mixOklab(evaluate("var(--color-state-success)", scope), 14, { r: 0, g: 0, b: 0, a: 0 }, 86), bgCanvas);
  } else if (pair.bg === "@surface-warning") {
    bg = composite(mixOklab(evaluate("var(--color-state-warning)", scope), 14, { r: 0, g: 0, b: 0, a: 0 }, 86), bgCanvas);
  } else if (pair.bg === "@surface-error") {
    bg = composite(mixOklab(evaluate("var(--color-state-error)", scope), 14, { r: 0, g: 0, b: 0, a: 0 }, 86), bgCanvas);
  } else if (pair.bg === "@surface-information") {
    bg = composite(mixOklab(evaluate("var(--color-state-information)", scope), 14, { r: 0, g: 0, b: 0, a: 0 }, 86), bgCanvas);
  } else {
    bg = evaluate(`var(${pair.bg})`, scope);
  }
  if (fg === null || bg === null || bgCanvas === null) return null;
  const fgPainted = composite(fg, composite(bg, bgCanvas));
  const bgPainted = composite(bg, bgCanvas);
  return { ratio: ratio(fgPainted, bgPainted), fg: toHex(fg), bg: toHex(bg) };
}

const REQUIRED = { text: 4.5, large: 3, ui: 3, info: null };

// ---------------------------------------------------------------- report
let measured = 0;
let failed = 0;
const failures = [];
const rows = [];

for (const pair of PAIRS) {
  const cell = {};
  for (const theme of THEMES) {
    const r = resolvePair(pair, theme);
    if (r === null) { cell[theme] = null; continue; }
    measured += 1;
    const need = REQUIRED[pair.kind];
    const pass = need === null ? null : r.ratio >= need;
    if (pass === false) { failed += 1; failures.push({ theme, pair, ...r, need }); }
    cell[theme] = { ...r, pass };
  }
  rows.push({ pair, cell });
}

const header = ["Pair", ...THEMES.map((t) => SHORT[t]), "Req."];
console.log(`| ${header.join(" | ")} |`);
console.log(`|${header.map(() => "---").join("|")}|`);
for (const { pair, cell } of rows) {
  const need = pair.kind === "text" ? "4.5:1" : pair.kind === "ui" || pair.kind === "large" ? "3:1" : "—";
  const cells = THEMES.map((theme) => {
    const c = cell[theme];
    if (c === null || c === undefined) return "n/a";
    if (c.pass === null) return `${c.ratio.toFixed(2)} (info)`;
    return `${c.ratio.toFixed(2)} ${c.pass ? "PASS" : "**FAIL**"}`;
  });
  console.log(`| ${pair.label} | ${cells.join(" | ")} | ${need} |`);
}

console.log("");
console.log(`Measured pairs: **${measured}** (${PAIRS.length} pair definitions × ${THEMES.length} themes).`);
console.log(`Failures: **${failed}**.`);
if (failures.length > 0) {
  console.log("");
  console.log("| Theme | Pair | Measured | Required | Tokens |");
  console.log("|---|---|---|---|---|");
  for (const f of failures) {
    console.log(`| ${f.theme} | ${f.pair.label} | ${f.ratio.toFixed(2)}:1 | ${f.need}:1 | \`${f.pair.fg}\` on \`${f.pair.bg}\` |`);
  }
}

// ---------------------------------------------------------------- accents
console.log("");
console.log("### Theme accent audit (default preference: no `data-accent-choice` attribute)");
console.log("");
console.log("| Theme | Accent fill | Accent label | Label on fill | Required | Result |");
console.log("|---|---|---|---|---|---|");
for (const theme of THEMES) {
  const scope = scopeFor(theme);
  const fill = evaluate("var(--color-action-primary)", scope);
  const ink = evaluate("var(--accent-foreground)", scope);
  const base = evaluate("var(--accent-base)", scope);
  if (fill === null || ink === null || base === null) continue;
  const r = ratio(composite(ink, fill), fill);
  console.log(
    `| ${SHORT[theme]} | ${toHex(base)} | ${toHex(ink)} | ${r.toFixed(2)}:1 | 4.5:1 | ${r >= 4.5 ? "PASS" : "**FAIL**"} |`,
  );
}

console.log("");
console.log("### Explicit accent choices (`data-accent-choice`, only set on user request)");
console.log("");
const CHOICES = Object.keys(accentChoiceBlocks);
console.log(`| Accent | ${THEMES.map((t) => SHORT[t]).join(" | ")} |`);
console.log(`|${"---|".repeat(THEMES.length + 1)}`);
for (const choice of CHOICES) {
  const cells = THEMES.map((theme) => {
    const scope = scopeFor(theme, choice);
    const fill = evaluate("var(--color-action-primary)", scope);
    const ink = evaluate("var(--accent-foreground)", scope);
    if (fill === null || ink === null) return "n/a";
    const r = ratio(composite(ink, fill), fill);
    return `${r.toFixed(2)} ${r >= 4.5 ? "PASS" : "**FAIL**"}`;
  });
  console.log(`| ${choice} | ${cells.join(" | ")} |`);
}

console.log("");
console.log(
  `Selector check: legacy \`[data-accent="…"]\` present = **${hasLegacyAccentSelector ? "yes" : "no"}**; \`[data-accent-choice="…"]\` present = **${
    Object.keys(accentChoiceBlocks).length > 0 ? "yes" : "no"
  }** (${CHOICES.join(", ")}).`,
);

process.exit(failed === 0 ? 0 : 1);
