# `scripts/` — repository guards

Five dependency-free Node guards plus the release observation script. They catch credentials, broken
tables, brand drift, low-contrast tokens and post-deploy regressions that compilers do not.

| Script | Guards | Runtime | Exit |
|---|---|---|---|
| `check-secrets.mjs` | credentials in any tracked text file | ~0.25 s | 1 on a finding, 2 on self-test failure |
| `check-docs.mjs` | Markdown tables, Mermaid fences, stale path citations | ~0.02 s | 1 on a finding |
| `check-brand-sync.mjs` | raster hash parity, glyph module parity, pending assets | ~0.005 s | 1 on drift (`--strict` also fails on pending) |
| `contrast-audit.mjs` | theme token contrast and accent selectors | ~0.2 s | 1 on a finding |
| `verify-all.mjs` | all guards plus web and Functions gates | full local runner | 1 on failure (`--continue` to run all) |
| `observe-release.mjs` | 15-minute release HTTP/security-header observation | configured window | 1 on failure |

Run them from the repository root.

**Cloudflare deploy.** `pnpm deploy:cloudflare` (root) delegates to the web workspace's
`opennextjs-cloudflare build && wrangler deploy`. OpenNext warns that Windows is not a fully
supported build host; on Windows with pnpm symlinks the esbuild stage can fail with
`Access is denied`. Build and deploy from Linux/WSL with `CLOUDFLARE_API_TOKEN` or an
interactive `wrangler login`. See `RELEASE_STATUS.md` for the deployed version id.

---

## `check-secrets.mjs`

Walks every tracked text file (respects `.gitignore`, skips `node_modules/`, `.next/`, `lib/`,
`test-results/`, `coverage/`, binary extensions, and files > 512 KB) and looks for:

- private-key blocks (`-----BEGIN … PRIVATE KEY-----`)
- AWS access-key ids and secret keys, GCP service-account JSON, `AIza…` API keys
- Stripe `sk_live`/`sk_test`/`rk_*`/`whsec_*`
- Alchemy, Helius, Coinbase Commerce, OpenAI-style `sk-…`, GitHub `ghp_…`, Slack `xox*-…`, `GOCSPX-…`
- three-segment JWTs (only when the payload actually decodes with `exp`/`sub`/`iss`)
- long base64 blobs assigned inside `.env` files
- a Firebase web key in a **non-`NEXT_PUBLIC_*`** position

A finding prints `file:line`, the pattern name, and a **redacted** preview (first 3 + last 3
characters). The value is never printed and never put in `--json`.

**Self-test.** `--self-test` runs 18 must-detect fixtures and 4 must-not-flag strings through the same
matchers, so a regex that stops matching fails CI instead of silently clearing every future commit.

**Suppression.** `secrets-scan:ignore-file` (within the first 40 lines) and `secrets-scan:ignore-line`
are honoured **only** under `scripts/` and `docs/`. A pragma anywhere else is itself a finding — a leak
must not be able to silence the scanner with one comment. The scanner's own fixture corpus is the one
file that uses the pragma.

## `check-docs.mjs`

1. **Tables** — every row must have the same cell count as its header. Escaped pipes (`\|`) count as
   content, not as separators, which is the bug that actually breaks these documents.
2. **Mermaid** — every ```mermaid block must have balanced `subgraph`/`alt`/`opt`/`loop`/`par`/
   `critical`/`rect`/`box` … `end`, must not contain a stray `end`, and must not put an unquoted
   parenthesis or brace inside a node label (`A[call (now)]` breaks the parser; `A["call (now)"]` is
   fine). A fence containing a diagram keyword but missing the `mermaid` tag is also a finding.
3. **Citations** — an inline-code path beginning `src/`, `functions/` or `scripts/` must resolve
   somewhere in the repo (root, `apps/web/`, `functions/`, `docs/`, `apps/web/src/`). Code fences are
   skipped: a sample is not a citation.

## `check-brand-sync.mjs`

1. **Raster parity** — every file in `apps/web/public` whose name also exists under `brand-assets/`
   must be byte-identical (sha256). A hand-edited PNG is drift.
2. **Glyph parity** — `apps/web/src/components/glyphs/index.tsx` must equal
   `brand-assets/glyph-components.tsx` **modulo the generated header comment**, so regenerating one
   without the other fails.
3. **Consumption** — every brand asset nothing consumes is listed as pending. Assets consumed through
   code that never names the file (the emblem geometry transcribed in `svg-source.tsx`) are recorded in
   an explicit map, because that is exactly the case a naive grep gets wrong.

## `verify-all.mjs`

Sequential runner: the five guards, then `pnpm lint|typecheck|test|build` (web) and
`npm run typecheck|lint|test|build|test:rules|test:integration` (functions). It records runtime,
Git state, lockfile hashes and build identity when `--record` is used.

- Stops at the first failure by default; `--continue` runs everything.
- `--fast` runs the guards only (used by the CI `guards` job and by anyone iterating on docs).
- **Deliberately excludes Playwright** in the local runner; CI owns browser installation and its own job.

---

## Where they run

| Script | CI job | Step |
|---|---|---|
| `check-secrets.mjs --self-test` | `guards` | "Secrets — self-test" |
| `check-secrets.mjs` | `guards` | "Secrets — live scan" |
| `check-docs.mjs` | `guards` | "Docs — tables, Mermaid, citations" |
| `check-brand-sync.mjs` | `guards` | "Brand — raster and glyph parity" |
| `contrast-audit.mjs` | `guards` | "Accessibility — token contrast audit" |
| `verify-all.mjs` | *not in CI* | local only — CI runs the same commands as separate jobs so a failure names itself |

`guards` runs before `web`, `functions` and `rules` (`needs: guards`), because it needs no install and
fails in seconds. See `.github/workflows/ci.yml`.

## Adding a guard

1. Put it in `scripts/`, use only `node:` builtins, print `file:line` plus a one-line reason, exit
   non-zero on a finding.
2. Make it **provable**: include a self-test or a fixture mode, or demonstrate a failing run in the
   commit message. A guard that has never failed has never been tested.
3. Add it to the `guards` job and to the table above.
