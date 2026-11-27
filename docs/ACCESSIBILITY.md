# AURELITH — Accessibility

**Snapshot 2026-11-26, turn 6 (contrast script run during this turn).** Target: **WCAG 2.2 Level AA** on every shipped surface. Nothing in
this document is a claim that the target is met — §2 measures what the tokens actually produce, and §6
lists what is missing.

Contrast numbers below are **computed**, not asserted: every ratio comes from
`docs/tools/contrast-audit.mjs` reading `apps/web/src/styles/themes.css`. Re-run it to reproduce.

---

## 1. Target per surface

| Surface | Routes | AA obligations that bind hardest |
|---|---|---|
| **Marketing / public** | `/`, `/pricing`, `/docs` | 1.4.3 contrast (4.5:1 body), 1.4.11 non-text (3:1), 2.4.4 link purpose, 1.4.4 resize to 200%, 2.3.1 no flashing — the animated orb on `/` must respect reduced motion |
| **Auth** | `/auth/sign-in`, `/auth/sign-up`, `/auth/verify`, `/auth/mfa`, `/auth/recover` | 3.3.1 error identification, 3.3.2 labels, 3.3.3 error suggestion, 4.1.3 status messages (errors announced), 2.4.3 focus order |
| **App shell** | `/(app)` routes | 2.4.1 bypass blocks (skip link), 2.4.3 focus order, 4.1.2 name/role/value on nav, 2.5.7 dragging (slider), 2.2.2 pause/stop for the streaming indicator |
| **Forms** | agent form, workflow form, knowledge collection, settings | 3.3.1/3.3.2/3.3.3, 1.3.1 programmatic labels, 4.1.3 live validation, 2.5.8 target size |
| **Dialogs / overlay** | `Dialog`, `Drawer`, command palette, menus | 2.4.3 focus trap + restore, 2.1.2 no keyboard trap, 4.1.2 `role="dialog"`/`aria-modal`, 1.4.13 content on hover/focus (tooltips) |
| **Data views** | tables, run traces, usage meters | 1.3.1 table semantics, 1.4.1 not colour-alone (domain badges carry glyph + label), 1.4.10 reflow at 320 px, 2.1.1 keyboard scroll |

Additional committed rules (from `docs/DESIGN_SYSTEM.md`): no colour-only meaning anywhere, visible
focus at all times, and `prefers-reduced-motion` honoured without gating content behind animation.

---

## 2. Contrast audit (measured)

### 2.0 Why this section was rewritten

The first audit **modelled** two tokens instead of reading them:

```js
borderDefault = text-primary @ 16%              // what --color-border-default used to be
inputBg       = mix(primary 62%, elevated 38%)  // ignored the per-theme override
```

After the remediation, `--color-input-border` is a **solid hex per theme** and Arctic's input
background is `#ffffff`, so the model produced twelve `FAIL` rows for pairs the app no longer paints.
Its accent note was equally stale: it described `[data-accent="…"]`, a selector that no longer exists.
Both are fixed here. The numbers below are read from the shipped stylesheet, not from an assumption
about it.

### 2.1 Method

1. Parse every `[data-theme="…"]` block and the global `html { … }` block of
   `apps/web/src/styles/themes.css`.
2. Resolve each audited token through `var()` chains, evaluating `color-mix(in oklab, …)` with
   premultiplied alpha (CSS Color 5) — **including percentage arguments that are themselves custom
   properties** (`var(--accent-mix)`).
3. Composite translucent values (14% state tints, any alpha) over the page background in sRGB.
4. Compare with WCAG 2.x relative luminance: **4.5:1** text, **3:1** UI boundaries and focus indicators.
5. Report informational pairs (disabled text, decorative dividers, input fill) with a ratio and no
   verdict, because WCAG exempts them and calling them failures is how a report loses credibility.

**Accent model.** `[data-accent-choice="…"]` is written **only when the user explicitly picks an
accent**; with the default preference the attribute is absent and each theme paints its own designed
`--accent-base`. So the main table audits the **default** state a first-time user sees, and a separate
table reports what an explicit choice would produce.

### 2.2 Coverage changed — here is exactly how

| Pair | Change | Why |
|---|---|---|
| `input border` (modeled 16%-alpha) | **replaced** by `input border vs input fill` and `input border vs canvas`, read from `--color-input-border` | the modeled token no longer exists; the real one is a solid hex |
| `input fill vs canvas` | **kept, demoted to informational** | the remediation deliberately put the 1.4.11 requirement on the border, not the fill. The fill still exists, so the row stays — with no verdict, because the design does not require it to carry contrast |
| `accent ink on canvas`, `accent ink on elevated` | **added** | `--color-text-accent` is new and is used as link/detail text in 5 places |
| `primary button label` | **re-scoped** from "white on the 72% mix" to `--accent-foreground` on `--color-action-primary` per theme | the old model hardcoded the arctic mix; now every theme's own accent is measured |
| six theme accents + explicit choices | **added** as two dedicated tables | per-theme accents are reachable again, so auditing only cyan would miss the point |
| `strong border on elevated` | **added** | `--color-border-strong` is now a real solid token used on hover |
| `body text on overlay` | **renamed** from "menus, popovers" | no behaviour change; the row is the same pair |
| `disabled primary label`, `divider` | **kept, informational** | exempt by WCAG 1.4.3 / decorative |

No pair was dropped for convenience. The only row that lost its verdict is `input fill vs canvas`, and
that is a documented design decision, not a gap.

### 2.3 Measured — `node docs/tools/contrast-audit.mjs` (verbatim)

| Pair | Obsidian | Arctic | Midnight | Solar | Aurora | High Contrast | Req. |
|---|---|---|---|---|---|---|---|
| body text on canvas | 17.78 PASS | 17.15 PASS | 16.21 PASS | 17.04 PASS | 17.21 PASS | 21.00 PASS | 4.5:1 |
| body text on secondary surface | 16.26 PASS | 15.83 PASS | 14.99 PASS | 16.37 PASS | 16.71 PASS | 19.80 PASS | 4.5:1 |
| body text on elevated surface | 14.60 PASS | 18.42 PASS | 14.06 PASS | 15.31 PASS | 15.90 PASS | 18.73 PASS | 4.5:1 |
| body text on overlay (menus) | 12.72 PASS | 18.42 PASS | 12.76 PASS | 13.96 PASS | 14.75 PASS | 17.40 PASS | 4.5:1 |
| secondary text on canvas | 11.35 PASS | 9.42 PASS | 9.74 PASS | 11.99 PASS | 10.66 PASS | 18.43 PASS | 4.5:1 |
| muted text on canvas | 7.58 PASS | 5.04 PASS | 6.12 PASS | 6.81 PASS | 7.33 PASS | 14.17 PASS | 4.5:1 |
| muted text on elevated surface | 6.22 PASS | 5.42 PASS | 5.31 PASS | 6.12 PASS | 6.77 PASS | 12.64 PASS | 4.5:1 |
| accent ink on canvas | 12.75 PASS | 5.93 PASS | 9.13 PASS | 10.10 PASS | 9.08 PASS | 13.65 PASS | 4.5:1 |
| accent ink on elevated surface | 10.47 PASS | 6.37 PASS | 7.91 PASS | 9.07 PASS | 8.39 PASS | 12.18 PASS | 4.5:1 |
| primary button label on accent fill | 12.45 PASS | 12.45 PASS | 9.20 PASS | 9.61 PASS | 7.04 PASS | 13.65 PASS | 4.5:1 |
| secondary button label | 13.68 PASS | 18.42 PASS | 14.06 PASS | 15.31 PASS | 15.90 PASS | 21.00 PASS | 4.5:1 |
| destructive button label | 6.68 PASS | 6.54 PASS | 7.55 PASS | 6.78 PASS | 7.85 PASS | 8.37 PASS | 4.5:1 |
| disabled primary label | 4.04 (info) | 4.43 (info) | 3.60 (info) | 4.13 (info) | 5.09 (info) | 8.39 (info) | — |
| success badge text | 7.46 PASS | 4.82 PASS | 7.53 PASS | 7.26 PASS | 9.02 PASS | 12.73 PASS | 4.5:1 |
| warning badge text | 8.58 PASS | 4.54 PASS | 8.40 PASS | 8.73 PASS | 9.61 PASS | 11.68 PASS | 4.5:1 |
| error badge text | 6.09 PASS | 4.85 PASS | 6.56 PASS | 6.09 PASS | 7.45 PASS | 7.90 PASS | 4.5:1 |
| information badge text | 6.61 PASS | 5.04 PASS | 7.14 PASS | 7.65 PASS | 7.31 PASS | 8.48 PASS | 4.5:1 |
| local domain badge | 11.66 PASS | 5.47 PASS | 11.40 PASS | 8.67 PASS | 10.90 PASS | 15.32 PASS | 4.5:1 |
| cloud domain badge | 7.44 PASS | 5.76 PASS | 8.43 PASS | 9.24 PASS | 8.59 PASS | 9.55 PASS | 4.5:1 |
| hybrid domain badge | 6.52 PASS | 5.43 PASS | 7.87 PASS | 8.71 PASS | 10.37 PASS | 11.62 PASS | 4.5:1 |
| unavailable domain badge | 5.20 PASS | 4.65 PASS | 5.04 PASS | 4.68 PASS | 5.70 PASS | 13.36 PASS | 4.5:1 |
| focus ring on canvas | 12.75 PASS | 4.76 PASS | 9.13 PASS | 12.61 PASS | 10.68 PASS | 14.67 PASS | 3:1 |
| input border vs input fill | 3.70 PASS | 3.76 PASS | 3.92 PASS | 3.78 PASS | 3.69 PASS | 21.00 PASS | 3:1 |
| input border vs canvas | 3.98 PASS | 3.50 PASS | 4.14 PASS | 3.94 PASS | 3.80 PASS | 21.00 PASS | 3:1 |
| strong border on elevated surface | 4.26 PASS | 4.51 PASS | 4.53 PASS | 4.26 PASS | 4.36 PASS | 18.73 PASS | 3:1 |
| input fill vs canvas (informational) | 1.07 (info) | 1.07 (info) | 1.06 (info) | 1.04 (info) | 1.03 (info) | 1.00 (info) | — |
| divider (decorative) | 1.19 (info) | 1.18 (info) | 1.19 (info) | 1.18 (info) | 1.15 (info) | 3.94 (info) | — |

Measured pairs: **162** (27 pair definitions × 6 themes).
Failures: **0**.

### Theme accent audit (default preference: no `data-accent-choice` attribute)

| Theme | Accent fill | Accent label | Label on fill | Required | Result |
|---|---|---|---|---|---|
| Obsidian | #55e6e0 | #04121a | 12.45:1 | 4.5:1 | PASS |
| Arctic | #55e6e0 | #04121a | 12.45:1 | 4.5:1 | PASS |
| Midnight | #8fb4ff | #06101f | 9.20:1 | 4.5:1 | PASS |
| Solar | #d5b77a | #1a1206 | 9.61:1 | 4.5:1 | PASS |
| Aurora | #a68aff | #100a26 | 7.04:1 | 4.5:1 | PASS |
| High Contrast | #00e5ff | #000000 | 13.65:1 | 4.5:1 | PASS |

### Explicit accent choices (`data-accent-choice`, only set on user request)

| Accent | Obsidian | Arctic | Midnight | Solar | Aurora | High Contrast |
|---|---|---|---|---|---|---|
| cyan | 12.45 PASS | 12.45 PASS | 12.51 PASS | 12.16 PASS | 12.60 PASS | 13.78 PASS |
| ion | 5.92 PASS | 5.92 PASS | 5.95 PASS | 5.78 PASS | 5.99 PASS | 6.55 PASS |
| amethyst | 6.96 PASS | 6.96 PASS | 6.99 PASS | 6.80 PASS | 7.04 PASS | 7.70 PASS |
| champagne | 9.84 PASS | 9.84 PASS | 9.84 PASS | 9.84 PASS | 9.84 PASS | 9.84 PASS |

Selector check: legacy `[data-accent="…"]` present = **no**; `[data-accent-choice="…"]` present = **yes** (cyan, ion, amethyst, champagne).

### 2.4 Before / after

| Pair | Before (pre-remediation audit) | After (this run) | Verdict |
|---|---|---|---|
| input border vs canvas | **1.40–1.52:1** FAIL in all six themes | **3.50–4.14:1**, High Contrast 21.00:1 | **fixed** |
| input border vs input fill | not measured (the fill was paired instead) | **3.69–3.92:1** (HC 21.00:1) | **fixed** |
| Arctic primary button label | **2.96:1** FAIL (white on the 72% mix) | **12.45:1** (dark ink `#04121a` on full-saturation cyan) | **fixed** |
| Arctic success badge | 4.14:1 FAIL | **4.82:1** | **fixed** |
| Arctic local-domain badge | 4.39:1 FAIL | **5.47:1** | **fixed** |
| Arctic accent-as-text | not measured | **5.93:1** on canvas, 6.37:1 elevated | new pair, passes |
| Dividers | 1.14–1.19:1 | 1.15–1.19:1 (High Contrast 3.94:1) | unchanged, exempt |

### 2.5 What the numbers say now

**Measured: 162 pairs (27 definitions × 6 themes). Failures: 0.** Every row that carries a verdict
passes, including the three classes the previous audit got wrong:

- **The input boundary now clears 3:1 by a real margin** (3.50–4.14 against the canvas, 3.69–3.92
  against its own fill). The remediation chose the border over the fill deliberately — the stylesheet
  says so — and it holds in every theme, with High Contrast at 21:1 rather than sitting at the same
  value as the others.
- **The Arctic label is fixed at the root**, not by darkening the mix: the theme now uses the same dark
  ink (`#04121a`) as the dark themes, so cyan stays cyan. The `cn()` merge bug that produced the
  1.39:1 reading in axe is separately fixed (§6 A2).
- **Per-theme accents are reachable again** (`[data-accent-choice]` only on explicit choice), and every
  theme's own accent label passes: 12.45 / 12.45 / 9.20 / 9.61 / 7.04 / 13.65. All four explicit
  choices pass on all six themes (5.78–13.78).

Residual, informational only: the input **fill** is 1.00–1.07:1 against the canvas. That is by design —
the border carries the requirement — but it means a form rendered without borders would fail 1.4.11, and
`Skeleton`/`Card` surfaces use the same near-invisible step. Any future "bordered inputs are noisy"
proposal must re-measure first.

### 2.6 What is *not* measured here

Chart series colours (`--chart-1..6` against their grid/axis tokens) are still unaudited — six values
per theme, and `a11y-tokens.test.ts` does not cover them. Third-party component internals are not
measured (there are none). Selection and scrollbar styling are not measured. Focus-ring contrast **is**
measured (12.75 / 4.76 / 9.13 / 12.61 / 10.68 / 14.67 on canvas) but only against the canvas, not
against every surface it can sit on.

## 3. Keyboard and focus contract

| Contract | Implementation | Verified in code? |
|---|---|---|
| Visible focus ring on every focusable element | `styles/globals.css:45-47` — `:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring-color); outline-offset: var(--focus-ring-offset) }`; high-contrast raises both to 3 px (`themes.css:619-620`) | yes, CSS exists; **no automated assertion** |
| Focus ring contrast | 4.76:1 – 14.67:1 against canvas (audit row "focus ring on canvas") | yes (measured) |
| Dialog traps focus and restores it | `components/ui/dialog.tsx:49` and `:148` call `useFocusTrap(panelRef, open, closeRef)`; hook at `lib/hooks/use-focus-trap.ts:24` | yes — implementation read; **no test** |
| Dialog semantics | `role="dialog"`, `aria-modal="true"`, `tabIndex={-1}` (`dialog.tsx:74-78`, `:171-175`) | yes |
| Escape closes | `closeOnEscape: true` default (`dialog.tsx:55`), disabled when `dismissible: false` (`:29`) | yes |
| Tabs: arrows, Home/End, roving tabindex | `components/ui/tabs.tsx:55-59` (ArrowRight/Left, Home, End) | yes — **no test** |
| Menu: arrows, Home/End, Escape | `components/ui/menu.tsx:74-83` | yes — **no test** |
| Command palette: arrows | `components/shell/command-palette.tsx:127-132`; e2e asserts it opens from the keyboard (`apps/web/e2e/dashboard.spec.ts:32`) | partially — open, not arrow navigation |
| Tab order | Natural DOM order; no positive `tabIndex` found in `src/components` | inspected |
| Skip link | `apps/web/src/app/layout.tsx:73` — `sr-only` → `focus:not-sr-only focus:fixed`, target `<main id="main" tabIndex={-1}>` (`components/shell/app-shell.tsx:62`) | **fixed**; not asserted by a test |

---

## 4. Reduced motion

Honoured in two layers, which is the right shape:

| Layer | Where | Effect |
|---|---|---|
| OS preference | `components/providers/theme-provider.tsx:32-34` — `matchMedia("(prefers-reduced-motion: reduce)")` sets `data-motion="reduced"` on `<html>` | app-wide |
| User preference | `stores/theme-store.ts` + `lib/design/boot-script.ts:22-24` (pre-hydration, no flash) | overrides OS |
| Emblem | `components/brand/LoadingEmblem.module.css:67` (`@media (prefers-reduced-motion: reduce)`) and `:80-86` (`html[data-motion="reduced"]`) disable orbit rotation, draw-on and pulse | the only looping animation in the product |
| Orb (marketing) | `components/marketing/orb-mount.tsx:33-38` — `useReducedMotion()` drives `data-motion-mode="static"`; the orb component itself never animates on its own | **fixed**; covered by `apps/web/e2e/motion-touch.spec.ts` |

What still animates under reduced motion: CSS transitions on hover/colour (`duration-fast`,
140 ms) and the toast enter/exit. Both are transform/opacity-only and short; the policy in
`docs/DESIGN_SYSTEM.md` §7 allows that, but nothing asserts it.

---

## 5. Targets, labels, live regions

| Contract | State | Evidence |
|---|---|---|
| Touch target ≥ 44 px | **met on coarse pointers** — `styles/globals.css:120-145`: `@media (pointer: coarse)` sets `--control-height-*` to 44/44/48 and applies `min-height: var(--control-height-md)` to buttons, `[role=button/switch/radio/tab]`, `select`, text inputs and `textarea`; icon-only buttons also get `min-width: 44px`. Class-level `h-8`/`h-10` (`button.tsx:23-24`) still applies to fine pointers, where 32/40 px is a density choice and 2.5.8 (24×24) passes. | rule read; covered by `apps/web/e2e/motion-touch.spec.ts` |
| Programmatic labels | `components/ui/field.tsx:45` (`<label htmlFor>`), `:101` (`htmlFor={inputId}`), `:113-116` (`id`, `aria-invalid`, `aria-describedby`) | implemented, **no test** |
| Error association | `aria-describedby` points at the message node (`field.tsx:39` builds `${htmlFor}-message`, `:57` sets the id) | implemented |
| Toast announcements | `components/ui/toast.tsx:101-111` — errors render `aria-live="assertive"` + `role="alert"`; informational/success use `aria-live="polite"` | implemented, **no test** |
| Alert vs status | Split by severity: errors render `aria-live="assertive"` + `role="alert"`, the rest stay `polite` (`components/ui/toast.tsx:101-111`) | **fixed** |
| Loading states | `components/ui/indicators.tsx` + `LoadingEmblem` carry text labels, no fabricated percentages (per `docs/ERROR_TAXONOMY.md` §10) | implemented |

---

## 6. Gap register (re-verified after the remediation)

Status was checked by reading the files, not by assuming the fix landed. Every "fixed" row names the
file:line that proves it.

| # | Gap | Status | Evidence |
|---|---|---|---|
| A1 | Input border below 3:1 (1.40–1.52) | **fixed** | `themes.css:618-643` defines a solid `--color-input-border` per theme; measured 3.50–4.14:1 (§2.4) |
| A2 | Arctic primary label 2.96:1 | **fixed** | `themes.css:113-117` (dark ink `#04121a`, mix 100%); `cn.ts:15-58` separates the type scale from colour utilities — verified by hand (§7). Measured 12.45:1 |
| A3 | No skip link | **fixed** | `apps/web/src/app/layout.tsx:73` — `sr-only` → `focus:not-sr-only focus:fixed` skip link; `<main id="main" tabIndex={-1}>` at `components/shell/app-shell.tsx:62` |
| A4 | Marketing orb ignores reduced motion | **fixed** | `components/marketing/orb-mount.tsx:33-38` — `useReducedMotion()` sets `data-motion-mode="static"` |
| A5 | 32/40 px controls below 44 px | **fixed for coarse pointers** | `styles/globals.css:120-145` — `@media (pointer: coarse)` raises `--control-height-*` to 44/44/48 and applies `min-height` to buttons, inputs, selects; icon-only controls get `min-width: 44px`. Mouse users keep the denser 32/40 px chrome, which is a density choice, not a WCAG one (2.5.8 needs 24×24 and passes either way) |
| A6 | Single `polite` live region for errors | **fixed** | `components/ui/toast.tsx:101-111` — assertive + `role="alert"` for errors, polite for the rest |
| A7 | Arctic badges 4.14/4.39 | **fixed** | measured 4.82 (success) and 5.47 (local domain) (§2.3) |
| A8 | Per-theme accents overridden by the accent layer | **fixed** | `themes.css:689-706` — `[data-accent-choice]` is written only on explicit choice; all six theme accents reachable, all pass (§2.3) |
| A9 | Chart palette unaudited | **open** | `--chart-1..6` are not covered by `a11y-tokens.test.ts` and not by `docs/tools/contrast-audit.mjs`. Six series × six themes is a real surface, and a chart is exactly where a low-contrast line goes unnoticed |
| A10 | No automated a11y assertion | **fixed** | `apps/web/e2e/a11y.spec.ts` (axe, **7 routes**, `DISABLED_RULES = []` at line 26) and `apps/web/src/lib/design/__tests__/a11y-tokens.test.ts` (asserts token ratios by parsing `themes.css`) |

### 6.1 What is still open, honestly

| Item | State | Why it matters |
|---|---|---|
| **Chart palette contrast (A9)** | unaudited | the only remaining colour surface with no measurement at all |
| **axe covers 7 routes** | `/`, `/pricing`, `/docs`, `/app`, `/app/intelligence`, `/app/settings/themes`, `/auth/sign-in` | the other authenticated routes (knowledge, agents, workflows, settings/privacy, sign-up, verify, MFA, recover, not-found) have **no automated axe coverage**. A clean run means "these seven are clean", not "the app is clean" |
| **MFA and SSO screens** | not built (`QA_MATRIX` #3, #4) | their accessibility cannot be audited because the flows do not exist; when they land they need the same axe + keyboard treatment |
| **Data views beyond the dashboard** | not exercised | tables, run traces and usage meters have no axe coverage on a populated state |
| **Focus ring on non-canvas surfaces** | measured only vs canvas | 4.76:1 (Arctic) is the tightest; on the elevated surface it is not measured |

## 7. Reproducing this document

```bash
node docs/tools/contrast-audit.mjs        # §2.3 table + accent tables; exit 1 on any FAIL
```

The script is deterministic — two consecutive runs are **byte-identical** (verified: `node docs/tools/contrast-audit.mjs | sha256sum` → `714fdd60…`, 54 lines). It exits **1 when any pair fails**, so it can be gated directly;
today it exits 0 with 0 failures, and it is not yet wired into CI.

### 7.1 The `cn()` fix, verified by hand

The axe finding that started the remediation was a **1.39:1 primary button label**, and the claimed
root cause was `cn()` collapsing `text-label` (a font size) and `text-accent-fg` (a colour) into one
`text-*` conflict. Verified by importing the shipped `cn()` and constructing the merge cases:

| Call | Result | Meaning |
|---|---|---|
| `cn("text-label", "text-accent-fg")` | `"text-label text-accent-fg"` | **both survive** — size and colour are independent groups |
| `cn("text-accent-fg", "text-label")` | `"text-accent-fg text-label"` | order-independent |
| `cn("text-accent-fg", "text-ink")` | `"text-ink"` | colour vs colour still last-wins |
| `cn("text-label", "text-body")` | `"text-body"` | size vs size still last-wins |
| `cn("text-ink-muted", "text-accent-ink")` | `"text-accent-ink"` | an unlisted colour still merges as a colour — no latent bug for `accent-ink`, which is absent from `COLOR_TOKENS` but used in five places |

The extension lives in `apps/web/src/lib/utils/cn.ts:15-58` (`extendTailwindMerge` with a
`font-size` group for `text-{display,title,section,heading,body,label,caption,numeric}` and a
`text-color` group for the colour tokens).

**Method note, disclosed:** the probe had to execute *inside* `apps/web` for `clsx` and
`tailwind-merge` to resolve; it was a temporary file (`__cn-probe.mjs`) written and deleted in the same
command. No source file, config or dependency was modified.

---

## 8. Independent verification (turn 10)

Four claims from the remediation were checked against the code rather than taken on trust.

| Claim | Verdict | Evidence |
|---|---|---|
| `cn()` distinguishes the text-size scale from text-colour utilities, which was the root cause of the 1.39:1 button label | **CONFIRMED** | `apps/web/src/lib/utils/cn.ts:15-58`; hand-run merge cases in §7.1 — `cn("text-label","text-accent-fg")` keeps both, colour-vs-colour and size-vs-size still resolve last-wins |
| No `[data-accent="…"]` selector remains; `[data-accent-choice="…"]` exists | **CONFIRMED** | `apps/web/src/styles/themes.css:693-706` defines only `[data-accent-choice="cyan\|ion\|amethyst\|champagne"]`; a regex over the file finds no legacy selector (the audit prints the same check). `a11y-tokens.test.ts:133-135` asserts both directions |
| `DISABLED_RULES` in the axe spec is empty | **CONFIRMED** | `apps/web/e2e/a11y.spec.ts:26` — `const DISABLED_RULES: readonly { id: string; reason: string }[] = [];`, and the builder only calls `disableRules` when the array is non-empty (`:51-53`) |
| The token test reads the shipped stylesheet rather than a duplicated table | **CONFIRMED** | `apps/web/src/lib/design/__tests__/a11y-tokens.test.ts:22` — `readFileSync(path.resolve(process.cwd(), "src/styles/themes.css"))`, parsed with `parseThemeBlocks`; **26 `expect` sites**, expanded by `it.each([...THEME_IDS])` to 6× per token group |

Two observations that came out of the verification and are worth keeping:

- The claim "24 assertions" understates the file: it contains 26 `expect` sites, several of which run
  six times (once per theme). The direction of the error is harmless — the test is stronger than
  claimed — but the count in a report should be the count in the file.
- `--color-accent-ink` is **not** in `COLOR_TOKENS` in `cn.ts`, while `text-accent-ink` is used in five
  places. Checked by hand: tailwind-merge still classifies the unlisted value as a colour
  (`cn("text-ink-muted","text-accent-ink")` → `text-accent-ink`), so there is no latent bug today. It is
  one unlisted token away from one, though — adding it costs one line.
