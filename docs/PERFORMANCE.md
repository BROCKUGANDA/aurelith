# AURELITH — Performance

**Snapshot 2026-11-26, turn 6.** This document contains **targets**, a **measurement protocol**, and
exactly one measured number (client bundle weight, §4). It contains **no Lighthouse score, no field
data, and no claimed LCP/CLS/INP** — none has been measured, and inventing one would poison every
later decision that trusts it.

Rule (normative): **a performance number is publishable only with the run artifact committed.** A
number typed into a document without its trace, JSON report or build log is a rumour and is deleted on
sight.

---

## 1. Budgets (targets, not measurements)

Per-route budgets for the App Router. "Initial JS" = everything the browser must download and parse
before the route is interactive, gzipped, excluding lazy chunks.

| Route | Initial JS (gz) | LCP (p75, mid-tier mobile) | CLS | INP (p75) | Notes |
|---|---|---|---|---|---|
| `/` (marketing) | ≤ 180 KB | ≤ 2.5 s | ≤ 0.05 | ≤ 200 ms | orb is the only 3D-ish surface; must be lazily mounted and `prefers-reduced-motion` aware |
| `/pricing` | ≤ 150 KB | ≤ 2.0 s | ≤ 0.05 | ≤ 200 ms | static content, no client state |
| `/docs` | ≤ 160 KB | ≤ 2.0 s | ≤ 0.05 | ≤ 200 ms | long prose; no hydration-heavy widgets |
| `/auth/*` | ≤ 170 KB | ≤ 2.0 s | ≤ 0.02 | ≤ 200 ms | form-first; fonts must not block LCP |
| `/app` (dashboard shell) | ≤ 260 KB | ≤ 2.5 s | ≤ 0.10 | ≤ 200 ms | shell + sidebar + command palette |
| `/app/intelligence` | ≤ 320 KB | ≤ 2.5 s | ≤ 0.10 | ≤ 300 ms | streaming transcript; INP budget relaxed for long lists |
| `/app/knowledge` | ≤ 300 KB | ≤ 2.5 s | ≤ 0.10 | ≤ 200 ms | dropzone + tables |
| `/app/agents`, `/app/workflows` | ≤ 300 KB | ≤ 2.5 s | ≤ 0.10 | ≤ 200 ms | forms with zod resolvers |
| `/app/settings/*` | ≤ 220 KB | ≤ 2.0 s | ≤ 0.05 | ≤ 200 ms | |

Rationale for the numbers: they are set so a mid-tier Android device on a throttled connection
(4× CPU, ~1.6 Mbps) can reach interactive in roughly the LCP budget. They are **engineering targets
agreed for this project**, not industry benchmarks and not measurements of this codebase.

Hard rules that follow from the budgets:

1. `three` / `@react-three/*` / `recharts` are declared dependencies but unused — if they ever ship,
   they must be lazy and route-scoped, or the `/` budget is impossible.
2. The command palette, dialogs and the file dropzone are lazy (they are not needed for first paint).
3. Fonts are `next/font` local with `display: swap`; no render-blocking webfont.
4. No route may import a repository that pulls the Firebase SDK into the initial chunk.

---

## 2. Measurement protocol

Two complementary measurements. Both must be run; neither replaces the other.

### 2.1 Bundle (static, per route)

```bash
cd apps/web && pnpm build            # writes .next/
node -e "…"                          # see §2.3 — sums per-route initial JS and gzips it
```

Source of truth for per-route chunks is the App Router build manifest. At this snapshot
`apps/web/.next/app-build-manifest.json` **does not exist**, and `apps/web/.next/build-manifest.json` contains only
`{"/_app": []}` (the pages-router shape), so **per-route initial JS cannot be derived from the current
artifact**. Until that file is emitted (or the run is measured over the wire), the only honest bundle
figure is the whole client bundle (§4).

### 2.2 Runtime (LCP / CLS / INP)

Playwright + `PerformanceObserver`, one spec per route, six-run median, throttled:

```ts
// conceptual — not committed as a spec yet
const lcp = await page.evaluate(() => new Promise<number>((resolve) => {
  new PerformanceObserver((list) => {
    const entries = list.getEntries();
    resolve(entries[entries.length - 1].startTime);
  }).observe({ type: "largest-contentful-paint", buffered: true });
}));
```

Protocol requirements (each one exists because skipping it produces a number that cannot be compared):

| Requirement | Why |
|---|---|
| Throttling: CPU 4×, network ~1.6 Mbps / 150 ms RTT (CDP `Emulation.setCPUThrottlingRate`, `Network.emulateNetworkConditions`) | desktop-local numbers are not the product |
| Cold cache per run (`--disable-application-cache`, fresh context) | otherwise LCP measures the second visit |
| Six runs, report the **median** and the spread | a single run is noise; the spread tells you if the median is meaningful |
| Navigation type recorded (`navigate` vs `reload` vs `back_forward`) | INP/LCP differ by an order of magnitude |
| Artifact: Playwright JSON report + the trace, committed under `apps/web/test-results/perf/<run-id>/` | the publishable-evidence rule |
| CLS measured with `layout-shift` + `hadRecentInput` filtered | including input-driven shifts inflates CLS |
| INP measured from the `event` timing entries, 98th percentile of interactions | a single slow click is not INP |

### 2.3 What to compute for the bundle row

```bash
cd apps/web
node --input-type=module -e '
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { globSync } from "node:fs";           // Node 22+
const files = globSync(".next/static/chunks/*.js");
let raw = 0, gz = 0;
for (const f of files) { const b = readFileSync(f); raw += b.length; gz += gzipSync(b, { level: 9 }).length; }
console.log({ files: files.length, rawKiB: (raw/1024).toFixed(1), gzipKiB: (gz/1024).toFixed(1) });
'
```

That is the exact procedure behind §4.

---

## 3. Local measurement

| Step | Command | Output to keep |
|---|---|---|
| 1. Production build | `pnpm --filter @aurelith/web build` | the build log (route table with sizes) |
| 2. Bundle sum | §2.3 | JSON printed to stdout → commit under `perf/` |
| 3. Serve the build | `pnpm --filter @aurelith/web start` | — |
| 4. Runtime run | `pnpm --filter @aurelith/web test:e2e -- --project=chromium` (once a perf spec exists) | Playwright JSON + trace |
| 5. Record | append a row to §4 with date, commit, run id, and the artifact path | — |

A laptop number is a **local** number. It may be recorded; it may not be published as the product's
performance, and it may not be compared against field data.

---

## 4. Measured baseline (only what exists)

| Metric | Value | Source | Notes |
|---|---|---|---|
| Client JS, whole app (all routes, one build) | **35 chunks, 2 942.2 KiB raw / 863.9 KiB gzip** | `apps/web/.next/static/chunks/*.js`, measured during this turn | **Upper bound**, not per-route: it sums every chunk including lazily-loaded ones. Not comparable to §1 budgets. |
| CSS | **2 files, 78.8 KiB raw / 14.8 KiB gzip** | `apps/web/.next/static/chunks/*.css` | Tailwind 4 output |
| Per-route initial JS | **not measured** | — | `apps/web/.next/app-build-manifest.json` absent; `apps/web/.next/build-manifest.json` has no App Router routes |
| LCP / CLS / INP | **not measured** | — | no perf spec, no trace, no field data |
| Lighthouse | **not run** | — | deliberately: a score without a committed report is exactly the fabricated number this document forbids |

Caveat on the baseline above: during this turn a concurrent `next build` rewrote `.next/` (BUILD_ID was
replaced mid-read). The bundle figures were taken from a stable directory state before that rebuild and
are reproducible with §2.3; re-measure after the build settles.

### 4.1 Existing test artifacts (performance-adjacent)

| Artifact | What it shows |
|---|---|
| `apps/web/test-results/dashboard-workspace-smoke--…` | a Playwright run with traces and screenshots; it **failed**, so it is evidence of a red e2e, not of performance |
| `apps/web/e2e/dashboard.spec.ts`, `routing.spec.ts` | functional assertions only — **no timing assertions anywhere** |

There is no performance regression gate in CI. Adding one means adding a spec + a threshold, both of
which are code changes in `apps/web` (out of scope for this document).

---

## 5. Why the budgets matter here specifically

The product's core loop is *type → stream tokens → read*. Three budgets do the real work:

1. **Initial JS** decides whether the app is usable on a mid-tier device at all; the Firebase SDK and a
   charting library in the wrong chunk would blow it.
2. **INP** decides whether typing into the composer feels immediate; a 300 ms INP on a streaming
   transcript is the difference between "app" and "web page".
3. **CLS** decides whether the transcript jumps while tokens arrive — a layout shift on every token is
   the classic streaming UI defect.

Until a route is measured, its budget is an intention, not a guarantee. `docs/QA_MATRIX.md` records
that the streaming paths themselves are unverified.
